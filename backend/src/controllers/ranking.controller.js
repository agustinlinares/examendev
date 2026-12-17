import { query } from '../db/pool.js';

function inicioDeSemana(ahora = new Date()) {
  const d = new Date(ahora);
  d.setHours(0, 0, 0, 0);
  const dia = (d.getDay() + 6) % 7; // lunes = 0
  d.setDate(d.getDate() - dia);
  return d;
}

// Clasificación de la trivia: por cada usuario y módulo cuenta SOLO su mejor partida, y el ranking
// suma esas mejores. Jugar más no da puntos; jugar mejor, sí. Las partidas de práctica, examen y
// repaso no cuentan (sus respuestas se ven en los tests y se podrían repetir sin límite).
//   tipo 'modulo'  -> la mejor partida de cada usuario en ese módulo
//   tipo 'semanal' -> igual que el global, pero solo con partidas de esta semana (desde el lunes)
//   ciclo          -> solo módulos de ese ciclo
// ejecutar: query o client.query (para usarlo dentro de una transacción).
export async function calcularClasificacion({ tipo = 'global', moduloId = null, ciclo = null } = {}, ejecutar = query) {
  const params = [];
  const condiciones = ["p.finalizada = TRUE", "p.modo = 'trivia'", 'p.modulo_id IS NOT NULL'];

  if (moduloId) {
    params.push(moduloId);
    condiciones.push(`p.modulo_id = $${params.length}`);
  }
  if (tipo === 'semanal') {
    params.push(inicioDeSemana().toISOString());
    condiciones.push(`p.fecha >= $${params.length}`);
  }
  if (ciclo && tipo !== 'modulo') {
    params.push(ciclo.toLowerCase());
    condiciones.push(
      `EXISTS (SELECT 1 FROM ciclo_modulo cm WHERE cm.modulo_id = p.modulo_id AND cm.ciclo_id = $${params.length})`
    );
  }

  const sql = `
    WITH filtradas AS (
      SELECT p.usuario_id, p.modulo_id, p.puntos_obtenidos, p.racha_max, p.fecha
      FROM partidas p
      WHERE ${condiciones.join(' AND ')}
    ),
    mejores AS (
      SELECT DISTINCT ON (usuario_id, modulo_id) usuario_id, modulo_id, puntos_obtenidos
      FROM filtradas
      ORDER BY usuario_id, modulo_id, puntos_obtenidos DESC, fecha ASC
    ),
    por_usuario AS (
      SELECT usuario_id, SUM(puntos_obtenidos)::int AS puntos, COUNT(*)::int AS modulos
      FROM mejores
      GROUP BY usuario_id
    ),
    actividad AS (
      SELECT usuario_id, COUNT(*)::int AS partidas, COALESCE(MAX(racha_max), 0)::int AS racha
      FROM filtradas
      GROUP BY usuario_id
    )
    SELECT u.id AS usuario_id, u.nick, u.avatar_url, u.ciclo_actual_id,
           pu.puntos, pu.modulos, a.partidas,
           GREATEST(u.mejor_racha, a.racha)::int AS mejor_racha
    FROM por_usuario pu
    JOIN actividad a ON a.usuario_id = pu.usuario_id
    JOIN usuarios u ON u.id = pu.usuario_id
    ORDER BY pu.puntos DESC, mejor_racha DESC, u.id ASC
  `;
  const resultado = await ejecutar(sql, params);
  return resultado.rows;
}

// GET /ranking -> Soporta tanto el contrato de docs/API.md (filas, total, miPosicion)
// como el contrato del PDF (clasificacion)
export async function getRanking(req, res) {
  try {
    const { tipo, modulo_id, moduloId, ciclo, limite } = req.queryValidado;
    const modFiltro = moduloId || modulo_id || null;
    const filas = await calcularClasificacion({ tipo, moduloId: modFiltro, ciclo });
    const resultado = { rows: filas };

    const todasLasFilas = resultado.rows.map((r, idx) => ({
      posicion: idx + 1,
      usuario_id: r.usuario_id,
      nick: r.nick,
      avatar_url: r.avatar_url || 'zorro',
      ciclo_actual_id: r.ciclo_actual_id,
      usuario: {
        id: String(r.usuario_id),
        nick: r.nick,
        avatar: r.avatar_url || 'zorro',
      },
      puntos: Number(r.puntos),
      partidas: Number(r.partidas),
      modulos: Number(r.modulos),
      mejorRacha: Number(r.mejor_racha),
      mejor_racha: Number(r.mejor_racha),
    }));

    const usuarioLogueadoId = req.usuario?.id ? String(req.usuario.id) : null;
    const miPosicion = usuarioLogueadoId
      ? todasLasFilas.find((f) => f.usuario.id === usuarioLogueadoId) ?? null
      : null;

    const filasLimitadas = todasLasFilas.slice(0, limite);

    return res.json({
      tipo,
      modulo_id: modFiltro,
      filas: filasLimitadas,
      total: todasLasFilas.length,
      miPosicion,
      clasificacion: filasLimitadas,
    });
  } catch (err) {
    console.error('Error en getRanking:', err);
    return res.status(500).json({
      mensaje: 'Error al obtener el ranking',
      error: 'Error al obtener el ranking',
    });
  }
}
