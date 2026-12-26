import crypto from 'node:crypto';
import { pool, query } from '../db/pool.js';
import { calcularClasificacion } from './ranking.controller.js';

// Reglas del juego según el PDF (Página 3)
const PUNTOS_POR_ACIERTO = 5;   // +5 puntos por respuesta correcta (150 máx en 30 preguntas)
const DESCUENTO_POR_FALLO = -2; // -2 puntos por fallo para que responder al azar no compense

// Reglas oficiales de puntuación de Trivia (idénticas al frontend: 100 + rapidez × racha)
const TRIVIA = {
  segundosPorPregunta: 20,
  base: 100,
  bonusMaxRapidez: 50,
  maxPartidasPorMinuto: 3,
  minSegundosPorRespuesta: 0.5,
  // Margen por la latencia de red: una respuesta que llega hasta 3 s después del límite aún cuenta.
  margenRespuestaSegundos: 3,
  margenCaducidadSegundos: 300,
  multiplicadores: [
    { desde: 5, valor: 2 },
    { desde: 3, valor: 1.5 },
  ],
};

function barajar(lista) {
  const copia = [...lista];
  for (let i = copia.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copia[i], copia[j]] = [copia[j], copia[i]];
  }
  return copia;
}

const esPreguntaDificil = (p) => p?.dificultad === 'dificil' || Boolean(p?.codigo);

function seleccionarPreguntasTrivia(preguntas, cantidad) {
  if (preguntas.length <= cantidad) return barajar(preguntas);
  const dificiles = barajar(preguntas.filter(esPreguntaDificil));
  const normales = barajar(preguntas.filter((p) => !esPreguntaDificil(p)));

  const cupoDificiles = Math.min(dificiles.length, Math.max(3, Math.round(cantidad * 0.2)));
  const elegidasDificiles = dificiles.slice(0, cupoDificiles);
  const elegidasNormales = normales.slice(0, Math.max(0, cantidad - elegidasDificiles.length));
  const restantes =
    elegidasDificiles.length + elegidasNormales.length < cantidad
      ? dificiles.slice(elegidasDificiles.length, cantidad - elegidasNormales.length)
      : [];

  return barajar([...elegidasNormales, ...elegidasDificiles, ...restantes]);
}

function multiplicadorDeRachaTrivia(racha) {
  return TRIVIA.multiplicadores.find((m) => racha >= m.desde)?.valor ?? 1;
}

function calcularPuntosTrivia({ acierto, segundosRestantes, racha, dificultad }) {
  const factorDificultad = dificultad === 'dificil' ? 2 : 1;
  if (!acierto) return { base: 0, rapidez: 0, multiplicador: 1, factorDificultad, total: 0 };
  const proporcion = Math.max(0, Math.min(1, segundosRestantes / TRIVIA.segundosPorPregunta));
  const base = TRIVIA.base * factorDificultad;
  const rapidez = Math.round(TRIVIA.bonusMaxRapidez * proporcion * factorDificultad);
  const multiplicador = multiplicadorDeRachaTrivia(racha);
  return {
    base,
    rapidez,
    multiplicador,
    factorDificultad,
    total: Math.round((base + rapidez) * multiplicador),
  };
}

function obtenerTemporadaSemanal() {
  const ahora = new Date();
  const inicioAno = new Date(ahora.getFullYear(), 0, 1);
  const dias = Math.floor((ahora - inicioAno) / (24 * 60 * 60 * 1000));
  const semana = Math.ceil((dias + inicioAno.getDay() + 1) / 7);
  return `${ahora.getFullYear()}-W${String(semana).padStart(2, '0')}`;
}

async function actualizarFilaRanking(client, { usuarioId, moduloId, certificacionId, temporada, puntosDelta, sumarPartida }) {
  const existe = await client.query(
    `SELECT id, puntos, partidas_jugadas
     FROM ranking
     WHERE usuario_id = $1
       AND temporada = $2
       AND COALESCE(modulo_id, '') = COALESCE($3, '')
       AND COALESCE(certificacion_id, '') = COALESCE($4, '')`,
    [usuarioId, temporada, moduloId ?? null, certificacionId ?? null]
  );

  if (existe.rowCount > 0) {
    const fila = existe.rows[0];
    const nuevosPuntos = Math.max(0, fila.puntos + puntosDelta);
    const nuevasPartidas = fila.partidas_jugadas + (sumarPartida ? 1 : 0);
    await client.query(
      `UPDATE ranking
       SET puntos = $1, partidas_jugadas = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id = $3`,
      [nuevosPuntos, nuevasPartidas, fila.id]
    );
  } else {
    const puntosIniciales = Math.max(0, puntosDelta);
    await client.query(
      `INSERT INTO ranking (usuario_id, modulo_id, certificacion_id, temporada, puntos, partidas_jugadas)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [usuarioId, moduloId ?? null, certificacionId ?? null, temporada, puntosIniciales, sumarPartida ? 1 : 0]
    );
  }
}

// Obtiene el id del usuario autenticado por JWT (sin fallback a otros usuarios)
async function obtenerUsuarioActivoId(_client, reqUsuario) {
  if (!reqUsuario?.id) {
    throw new Error('Usuario no autenticado');
  }
  return reqUsuario.id;
}

// POST /partidas -> Crea una nueva partida (práctica, simulacro, repaso o trivia)
export async function crearPartida(req, res) {
  const client = await pool.connect();
  try {
    const usuarioId = await obtenerUsuarioActivoId(client, req.usuario);
    const { modulo_id, certificacion_id, modo } = req.body;

    const resultado = await client.query(
      `INSERT INTO partidas (usuario_id, modulo_id, certificacion_id, modo)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [usuarioId, modulo_id ?? null, certificacion_id ?? null, modo]
    );

    return res.status(201).json(resultado.rows[0]);
  } catch (err) {
    console.error('Error en crearPartida:', err);
    return res.status(500).json({ error: 'Error al iniciar la partida' });
  } finally {
    client.release();
  }
}

// POST /respuestas -> Endpoint clave del PDF (Página 3)
// Envía una respuesta; el servidor valida si es correcta y devuelve los puntos y la explicación
export async function enviarRespuesta(req, res) {
  const client = await pool.connect();
  try {
    const usuarioId = await obtenerUsuarioActivoId(client, req.usuario);
    const { partida_id, pregunta_id, opcion_id } = req.body;

    await client.query('BEGIN');

    // 1. Verificar que la partida existe y pertenece al usuario
    const resPartida = await client.query(
      'SELECT * FROM partidas WHERE id = $1 AND usuario_id = $2',
      [partida_id, usuarioId]
    );
    if (resPartida.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Partida no encontrada para este usuario' });
    }
    const partida = resPartida.rows[0];

    // 2. Evitar responder dos veces la misma pregunta en la misma partida
    const yaRespondida = await client.query(
      'SELECT id FROM respuestas WHERE partida_id = $1 AND pregunta_id = $2',
      [partida_id, pregunta_id]
    );
    if (yaRespondida.rowCount > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Esta pregunta ya fue respondida en esta partida' });
    }

    // 3. Buscar la pregunta y su opción correcta en el servidor
    const resPregunta = await client.query(
      `SELECT p.id, p.explicacion, p.tema_id,
              (SELECT o.id FROM opciones o WHERE o.pregunta_id = p.id AND o.es_correcta = TRUE LIMIT 1) AS opcion_correcta_id
       FROM preguntas p
       WHERE p.id = $1`,
      [pregunta_id]
    );

    if (resPregunta.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pregunta no encontrada' });
    }

    const { explicacion, opcion_correcta_id } = resPregunta.rows[0];
    const es_correcta = opcion_id != null && Number(opcion_id) === Number(opcion_correcta_id);

    // 4. Calcular puntos (+5 acierto, -2 fallo, 0 si la dejó en blanco)
    let puntos_sumados = 0;
    if (opcion_id != null) {
      puntos_sumados = es_correcta ? PUNTOS_POR_ACIERTO : DESCUENTO_POR_FALLO;
    }

    // Si estaba en modo 'repaso' y la acierta, marcar sus fallos previos de esta pregunta como dominados
    const dominada = partida.modo === 'repaso' && es_correcta;
    if (dominada) {
      await client.query(
        `UPDATE respuestas
         SET dominada = TRUE
         WHERE usuario_id = $1 AND pregunta_id = $2`,
        [usuarioId, pregunta_id]
      );
    }

    // 5. Registrar la respuesta en la tabla 'respuestas'
    const resRespuesta = await client.query(
      `INSERT INTO respuestas (partida_id, usuario_id, pregunta_id, opcion_id, es_correcta, puntos_sumados, dominada)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, respondida_en`,
      [partida_id, usuarioId, pregunta_id, opcion_id ?? null, es_correcta, puntos_sumados, dominada]
    );

    // 6. Actualizar contadores de la partida
    const nuevosPuntosPartida = Math.max(0, partida.puntos_obtenidos + puntos_sumados);
    const resPartidaActualizada = await client.query(
      `UPDATE partidas
       SET aciertos = aciertos + $1,
           fallos = fallos + $2,
           puntos_obtenidos = $3
       WHERE id = $4
       RETURNING aciertos, fallos, puntos_obtenidos`,
      [es_correcta ? 1 : 0, !es_correcta && opcion_id != null ? 1 : 0, nuevosPuntosPartida, partida_id]
    );

    // 7. Actualizar racha y puntos totales del usuario
    const resUsuario = await client.query(
      `UPDATE usuarios
       SET puntos_totales = GREATEST(0, puntos_totales + $1),
           racha_actual = CASE WHEN $2 THEN racha_actual + 1 ELSE 0 END,
           mejor_racha = CASE
             WHEN $2 AND (racha_actual + 1) > mejor_racha THEN racha_actual + 1
             ELSE mejor_racha
           END
       WHERE id = $3
       RETURNING puntos_totales, racha_actual, mejor_racha`,
      [puntos_sumados, es_correcta, usuarioId]
    );

    // 8. Actualizar tabla ranking (Global, por módulo/certificación y semanal)
    const semanaActual = obtenerTemporadaSemanal();
    // Ranking Global total
    await actualizarFilaRanking(client, {
      usuarioId,
      moduloId: null,
      certificacionId: null,
      temporada: 'GLOBAL',
      puntosDelta: puntos_sumados,
      sumarPartida: false,
    });
    // Ranking por Módulo o Certificación
    if (partida.modulo_id || partida.certificacion_id) {
      await actualizarFilaRanking(client, {
        usuarioId,
        moduloId: partida.modulo_id,
        certificacionId: partida.certificacion_id,
        temporada: 'GLOBAL',
        puntosDelta: puntos_sumados,
        sumarPartida: false,
      });
    }
    // Ranking Semanal
    await actualizarFilaRanking(client, {
      usuarioId,
      moduloId: partida.modulo_id,
      certificacionId: partida.certificacion_id,
      temporada: semanaActual,
      puntosDelta: puntos_sumados,
      sumarPartida: false,
    });

    await client.query('COMMIT');

    return res.status(201).json({
      respuesta_id: resRespuesta.rows[0].id,
      pregunta_id,
      opcion_elegida_id: opcion_id ?? null,
      es_correcta,
      opcion_correcta_id,
      explicacion,
      puntos_sumados,
      partida: resPartidaActualizada.rows[0],
      usuario: resUsuario.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error en enviarRespuesta:', err);
    return res.status(500).json({ error: 'Error al validar la respuesta en el servidor' });
  } finally {
    client.release();
  }
}

// PATCH /partidas/:id/finalizar -> Cierra la partida y guarda el tiempo empleado
export async function finalizarPartida(req, res) {
  try {
    const usuarioId = req.usuario.id;
    const partidaId = Number(req.params.id);
    const { tiempo_segundos } = req.body;

    const resultado = await query(
      `UPDATE partidas
       SET finalizada = TRUE,
           tiempo_segundos = $1
       WHERE id = $2 AND usuario_id = $3
       RETURNING *`,
      [tiempo_segundos, partidaId, usuarioId]
    );

    if (resultado.rowCount === 0) {
      return res.status(404).json({ error: 'Partida no encontrada' });
    }

    return res.json(resultado.rows[0]);
  } catch (err) {
    console.error('Error en finalizarPartida:', err);
    return res.status(500).json({ error: 'Error al finalizar la partida' });
  }
}

// GET /respuestas/fallos -> Lista las preguntas falladas pendientes de dominar por el alumno
export async function getFallosPendientes(req, res) {
  try {
    const usuarioId = req.usuario.id;
    const { modulo_id } = req.query;
    const params = [usuarioId];
    let filtroModulo = '';

    if (modulo_id) {
      params.push(modulo_id);
      filtroModulo = `AND p.modulo_id = $2`;
    }

    const sql = `
      SELECT
        p.id AS pregunta_id,
        p.modulo_id,
        p.tema_id,
        t.nombre AS tema_nombre,
        p.enunciado,
        p.explicacion,
        COUNT(*) FILTER (WHERE r.es_correcta = FALSE)::int AS veces_fallada,
        COUNT(*) FILTER (WHERE r.es_correcta = TRUE)::int AS aciertos_despues,
        MAX(r.respondida_en) AS ultima_fecha
      FROM respuestas r
      JOIN preguntas p ON p.id = r.pregunta_id
      JOIN temas t ON t.id = p.tema_id
      WHERE r.usuario_id = $1
        AND r.dominada = FALSE
        ${filtroModulo}
      GROUP BY p.id, t.nombre
      HAVING COUNT(*) FILTER (WHERE r.es_correcta = FALSE) > 0
      ORDER BY ultima_fecha DESC
    `;

    const resultado = await query(sql, params);
    return res.json(resultado.rows);
  } catch (err) {
    console.error('Error en getFallosPendientes:', err);
    return res.status(500).json({ error: 'Error al obtener la lista de fallos' });
  }
}

// PATCH /respuestas/dominar/:preguntaId -> Botón "Ya la domino"
export async function marcarDominada(req, res) {
  const client = await pool.connect();
  try {
    const usuarioId = await obtenerUsuarioActivoId(client, req.usuario);
    const { preguntaId } = req.params;

    await client.query(
      `UPDATE respuestas
       SET dominada = TRUE
       WHERE usuario_id = $1 AND pregunta_id = $2`,
      [usuarioId, preguntaId]
    );

    return res.json({ mensaje: 'Pregunta marcada como dominada', pregunta_id: preguntaId });
  } catch (err) {
    console.error('Error en marcarDominada:', err);
    return res.status(500).json({ error: 'Error al marcar la pregunta como dominada' });
  } finally {
    client.release();
  }
}

// POST /progreso/intento -> Guarda un test completo realizado desde el frontend en PostgreSQL
// (Inserta en partidas, respuestas, actualiza usuarios y ranking)
export async function guardarIntentoCompleto(req, res) {
  const client = await pool.connect();
  try {
    const usuarioId = await obtenerUsuarioActivoId(client, req.usuario);
    const { moduloId, modo, preguntas, respuestas, segundos } = req.body;

    await client.query('BEGIN');

    let aciertos = 0;
    let fallos = 0;
    let puntosPartida = 0;

    const resPartida = await client.query(
      `INSERT INTO partidas (usuario_id, modulo_id, modo, tiempo_segundos, finalizada)
       VALUES ($1, $2, $3, $4, TRUE)
       RETURNING id, fecha`,
      [usuarioId, moduloId, modo, segundos ?? 0]
    );
    const partidaId = resPartida.rows[0].id;

    for (let i = 0; i < preguntas.length; i++) {
      const p = preguntas[i];
      const indiceElegido = respuestas[i];
      const textoElegido = indiceElegido !== null && indiceElegido !== undefined ? p.opciones[indiceElegido] : null;
      const esCorrecta = indiceElegido === p.correcta;

      let puntosDelta = 0;
      if (indiceElegido !== null && indiceElegido !== undefined) {
        if (esCorrecta) {
          aciertos++;
          puntosDelta = PUNTOS_POR_ACIERTO;
        } else {
          fallos++;
          puntosDelta = DESCUENTO_POR_FALLO;
        }
      } else {
        fallos++;
      }
      puntosPartida += puntosDelta;

      // Buscar el opcion_id real en PostgreSQL según el texto de la opción elegida
      let opcionId = null;
      if (textoElegido !== null) {
        const resOp = await client.query(
          `SELECT id FROM opciones WHERE pregunta_id = $1 AND texto = $2 LIMIT 1`,
          [p.id, textoElegido]
        );
        if (resOp.rowCount > 0) opcionId = resOp.rows[0].id;
      }

      const dominada = modo === 'repaso' && esCorrecta;
      if (dominada) {
        await client.query(
          `UPDATE respuestas SET dominada = TRUE WHERE usuario_id = $1 AND pregunta_id = $2`,
          [usuarioId, p.id]
        );
      }

      await client.query(
        `INSERT INTO respuestas (partida_id, usuario_id, pregunta_id, opcion_id, es_correcta, puntos_sumados, dominada)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [partidaId, usuarioId, p.id, opcionId, esCorrecta, puntosDelta, dominada]
      );
    }

    puntosPartida = Math.max(0, puntosPartida);

    await client.query(
      `UPDATE partidas
       SET aciertos = $1, fallos = $2, puntos_obtenidos = $3
       WHERE id = $4`,
      [aciertos, fallos, puntosPartida, partidaId]
    );

    await client.query(
      `UPDATE usuarios
       SET puntos_totales = GREATEST(0, puntos_totales + $1),
           racha_actual = racha_actual + $2,
           mejor_racha = GREATEST(mejor_racha, racha_actual + $2)
       WHERE id = $3`,
      [puntosPartida, aciertos, usuarioId]
    );

    const semanaActual = obtenerTemporadaSemanal();
    await actualizarFilaRanking(client, {
      usuarioId,
      moduloId: null,
      certificacionId: null,
      temporada: 'GLOBAL',
      puntosDelta: puntosPartida,
      sumarPartida: true,
    });
    await actualizarFilaRanking(client, {
      usuarioId,
      moduloId,
      certificacionId: null,
      temporada: 'GLOBAL',
      puntosDelta: puntosPartida,
      sumarPartida: true,
    });
    await actualizarFilaRanking(client, {
      usuarioId,
      moduloId,
      certificacionId: null,
      temporada: semanaActual,
      puntosDelta: puntosPartida,
      sumarPartida: true,
    });

    await client.query('COMMIT');

    return res.status(201).json({
      id: String(partidaId),
      moduloId,
      modo,
      aciertos,
      total: preguntas.length,
      nota: preguntas.length ? (aciertos / preguntas.length) * 10 : 0,
      puntos_obtenidos: puntosPartida,
      segundos: segundos ?? 0,
      fecha: resPartida.rows[0].fecha,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error en guardarIntentoCompleto:', err);
    return res.status(500).json({ error: 'Error al guardar el intento en PostgreSQL' });
  } finally {
    client.release();
  }
}

// GET /progreso -> Devuelve el historial de intentos y fallos del usuario desde PostgreSQL
export async function getProgresoUsuario(req, res) {
  const client = await pool.connect();
  try {
    const usuarioId = await obtenerUsuarioActivoId(client, req.usuario);

    const resPartidas = await client.query(
      `SELECT
         id::text AS id,
         modulo_id AS "moduloId",
         modo,
         aciertos,
         (aciertos + fallos) AS total,
         CASE WHEN (aciertos + fallos) > 0
           THEN ROUND((aciertos::numeric / (aciertos + fallos)) * 10, 2)::float
           ELSE 0
         END AS nota,
         tiempo_segundos AS segundos,
         fecha
       FROM partidas
       WHERE usuario_id = $1 AND finalizada = TRUE AND modulo_id IS NOT NULL
       ORDER BY fecha DESC
       LIMIT 200`,
      [usuarioId]
    );

    const resFallos = await client.query(
      `SELECT
         r.pregunta_id,
         COUNT(*) FILTER (WHERE r.es_correcta = FALSE)::int AS veces,
         (
           SELECT o.texto
           FROM respuestas r2
           LEFT JOIN opciones o ON o.id = r2.opcion_id
           WHERE r2.usuario_id = $1 AND r2.pregunta_id = r.pregunta_id AND r2.es_correcta = FALSE
           ORDER BY r2.respondida_en DESC
           LIMIT 1
         ) AS "ultimaRespuesta",
         MAX(r.respondida_en) FILTER (WHERE r.es_correcta = FALSE) AS fecha,
         COUNT(*) FILTER (
           WHERE r.es_correcta = TRUE
             AND r.respondida_en > COALESCE((
               SELECT MAX(r3.respondida_en) FROM respuestas r3
               WHERE r3.usuario_id = $1 AND r3.pregunta_id = r.pregunta_id AND r3.es_correcta = FALSE
             ), '1970-01-01')
         )::int AS "aciertosDespues",
         MAX(r.respondida_en) FILTER (WHERE r.es_correcta = TRUE) AS "ultimoAcierto"
       FROM respuestas r
       WHERE r.usuario_id = $1 AND r.dominada = FALSE
       GROUP BY r.pregunta_id
       HAVING COUNT(*) FILTER (WHERE r.es_correcta = FALSE) > 0`,
      [usuarioId]
    );

    const fallosMap = {};
    for (const f of resFallos.rows) {
      fallosMap[f.pregunta_id] = {
        veces: f.veces,
        ultimaRespuesta: f.ultimaRespuesta,
        fecha: f.fecha,
        aciertosDespues: f.aciertosDespues,
        ultimoAcierto: f.ultimoAcierto,
      };
    }

    const resPorPregunta = await client.query(
      `SELECT
         pregunta_id,
         COUNT(*) FILTER (WHERE es_correcta = TRUE)::int AS a,
         COUNT(*) FILTER (WHERE es_correcta = FALSE)::int AS f
       FROM respuestas
       WHERE usuario_id = $1
       GROUP BY pregunta_id`,
      [usuarioId]
    );

    const porPreguntaMap = {};
    for (const row of resPorPregunta.rows) {
      porPreguntaMap[row.pregunta_id] = { a: row.a, f: row.f };
    }

    return res.json({
      intentos: resPartidas.rows,
      fallos: fallosMap,
      porPregunta: porPreguntaMap,
    });
  } catch (err) {
    console.error('Error en getProgresoUsuario:', err);
    return res.status(500).json({ error: 'Error al cargar el progreso desde PostgreSQL' });
  } finally {
    client.release();
  }
}

// DELETE /progreso -> Reinicia el progreso del usuario en PostgreSQL
export async function reiniciarProgresoUsuario(req, res) {
  const client = await pool.connect();
  try {
    const usuarioId = await obtenerUsuarioActivoId(client, req.usuario);
    await client.query('BEGIN');
    await client.query('DELETE FROM respuestas WHERE usuario_id = $1', [usuarioId]);
    await client.query('DELETE FROM partidas WHERE usuario_id = $1', [usuarioId]);
    await client.query('DELETE FROM ranking WHERE usuario_id = $1', [usuarioId]);
    await client.query(
      'UPDATE usuarios SET puntos_totales = 0, racha_actual = 0, mejor_racha = 0 WHERE id = $1',
      [usuarioId]
    );
    await client.query('COMMIT');
    return res.json({ mensaje: 'Progreso reiniciado en PostgreSQL' });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error en reiniciarProgresoUsuario:', err);
    return res.status(500).json({ error: 'Error al reiniciar el progreso' });
  } finally {
    client.release();
  }
}

// POST /trivia/iniciar -> El servidor reparte las preguntas al empezar la partida (sin respuestas),
// guarda la hora de inicio y limita las partidas iniciadas por minuto por usuario.
export async function iniciarPartidaTrivia(req, res) {
  try {
    const usuarioId = req.usuario.id;
    const { moduloId, tema = null, cantidad = 20 } = req.body;

    // 1. Limitar partidas por minuto por usuario (contra envíos automatizados)
    const resRecientes = await query(
      `SELECT COUNT(*)::int AS total
       FROM trivia_sesiones
       WHERE usuario_id = $1
         AND iniciada_en > NOW() - INTERVAL '1 minute'`,
      [usuarioId]
    );
    if ((resRecientes.rows[0]?.total ?? 0) >= TRIVIA.maxPartidasPorMinuto) {
      return res.status(429).json({
        mensaje: 'Has iniciado demasiadas partidas de trivia seguidas. Espera un minuto antes de empezar otra.',
        error: 'Límite de partidas de trivia por minuto superado.',
      });
    }

    // 2. Verificar que el módulo existe y está activo
    const resMod = await query('SELECT id, nombre FROM modulos WHERE id = $1 AND activo = TRUE', [moduloId]);
    if (resMod.rowCount === 0) {
      return res.status(404).json({
        mensaje: 'El módulo indicado no existe o no está activo.',
        error: 'Módulo no encontrado.',
      });
    }

    // 3. Obtener preguntas activas del módulo (y tema opcional)
    const params = [moduloId];
    let filtroTema = '';
    if (tema !== null && tema !== undefined) {
      params.push(tema + 1);
      filtroTema = `AND t.orden = $${params.length}`;
    }

    const resPreguntas = await query(
      `SELECT
         p.id,
         p.modulo_id,
         (t.orden - 1)::int AS tema,
         p.enunciado,
         p.codigo,
         p.dificultad,
         (
           SELECT JSON_AGG(o.texto ORDER BY o.id ASC)
           FROM opciones o
           WHERE o.pregunta_id = p.id
         ) AS opciones
       FROM preguntas p
       JOIN temas t ON t.id = p.tema_id
       WHERE p.modulo_id = $1
         AND p.activa = TRUE
         ${filtroTema}`,
      params
    );

    const disponibles = resPreguntas.rows.filter((p) => Array.isArray(p.opciones) && p.opciones.length >= 2);
    if (disponibles.length === 0) {
      return res.status(404).json({
        mensaje: 'No hay preguntas activas disponibles para iniciar una trivia en este módulo.',
        error: 'Sin preguntas activas.',
      });
    }

    const seleccionadas = seleccionarPreguntasTrivia(disponibles, cantidad);
    const preguntaIds = seleccionadas.map((p) => p.id);
    const sesionId = crypto.randomUUID();

    // 4. Registrar la sesión con hora de inicio en PostgreSQL
    const resSesion = await query(
      `INSERT INTO trivia_sesiones (id, usuario_id, modulo_id, pregunta_ids, iniciada_en)
       VALUES ($1, $2, $3, $4::jsonb, NOW())
       RETURNING id, iniciada_en`,
      [sesionId, usuarioId, moduloId, JSON.stringify(preguntaIds)]
    );

    // 5. Devolver preguntas con opciones barajadas, NUNCA con respuesta correcta ni explicación
    const preguntas = seleccionadas.map((p) => ({
      id: p.id,
      moduloId: p.modulo_id,
      tema: p.tema,
      enunciado: p.enunciado,
      codigo: p.codigo ?? null,
      dificultad: p.dificultad ?? 'media',
      opciones: barajar(p.opciones),
    }));

    return res.status(201).json({
      sesionId: resSesion.rows[0].id,
      moduloId,
      iniciadaEn: new Date(resSesion.rows[0].iniciada_en).toISOString(),
      segundosPorPregunta: TRIVIA.segundosPorPregunta,
      preguntas,
    });
  } catch (err) {
    console.error('Error en iniciarPartidaTrivia:', err);
    return res.status(500).json({
      mensaje: 'Error al iniciar la partida de trivia.',
      error: 'Error al iniciar la partida de trivia.',
    });
  }
}

// Bloquea la sesión de trivia del usuario (FOR UPDATE) y valida que siga abierta.
// Devuelve { sesion } o { error: { status, cuerpo } }.
async function bloquearSesionTrivia(client, sesionId, usuarioId) {
  const resSesion = await client.query(
    `SELECT id, usuario_id, modulo_id, pregunta_ids, respuestas, indice_mostrado,
            iniciada_en, finalizada_en, pregunta_mostrada_en,
            EXTRACT(EPOCH FROM (NOW() - iniciada_en))::float AS transcurrido_segundos
     FROM trivia_sesiones
     WHERE id = $1
     FOR UPDATE`,
    [sesionId]
  );
  if (resSesion.rowCount === 0 || Number(resSesion.rows[0].usuario_id) !== Number(usuarioId)) {
    return {
      error: {
        status: 404,
        cuerpo: { mensaje: 'La sesión de trivia no existe o no pertenece a tu cuenta.', error: 'Sesión de trivia no encontrada.' },
      },
    };
  }
  const sesion = resSesion.rows[0];
  if (sesion.finalizada_en) {
    return {
      error: {
        status: 409,
        cuerpo: { mensaje: 'Esta partida de trivia ya ha finalizado.', error: 'Sesión ya finalizada.' },
      },
    };
  }
  const ids = Array.isArray(sesion.pregunta_ids) ? sesion.pregunta_ids : [];
  const maxDuracion = ids.length * TRIVIA.segundosPorPregunta + TRIVIA.margenCaducidadSegundos;
  if (Number(sesion.transcurrido_segundos) > maxDuracion) {
    return {
      error: {
        status: 400,
        cuerpo: { mensaje: 'La partida de trivia ha caducado por exceso de tiempo.', error: 'Sesión de trivia caducada.' },
      },
    };
  }
  sesion.pregunta_ids = ids;
  sesion.respuestas = Array.isArray(sesion.respuestas) ? sesion.respuestas : [];
  return { sesion };
}

// Comprueba que la pregunta indicada es la que toca ahora (las preguntas se contestan en orden y una sola vez).
function errorDeTurno(sesion, preguntaId) {
  const indice = sesion.respuestas.length;
  if (indice >= sesion.pregunta_ids.length) {
    return { status: 409, cuerpo: { mensaje: 'Ya has respondido todas las preguntas de esta partida.', error: 'Partida completa.' } };
  }
  if (!sesion.pregunta_ids.includes(preguntaId)) {
    return { status: 403, cuerpo: { mensaje: 'Esa pregunta no pertenece a esta partida de trivia.', error: 'Pregunta fuera de la sesión.' } };
  }
  if (sesion.respuestas.some((r) => r.pregunta_id === preguntaId)) {
    return { status: 409, cuerpo: { mensaje: 'Esa pregunta ya está respondida.', error: 'Pregunta ya respondida.' } };
  }
  if (sesion.pregunta_ids[indice] !== preguntaId) {
    return {
      status: 409,
      cuerpo: { mensaje: `Las preguntas se responden en orden: ahora toca la ${indice + 1}.`, error: 'Pregunta fuera de turno.' },
    };
  }
  return null;
}

// POST /trivia/:sesionId/mostrar -> El navegador avisa de que muestra la pregunta que toca:
// desde ese momento el servidor cuenta su tiempo.
export async function mostrarPreguntaTrivia(req, res) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { sesion, error } = await bloquearSesionTrivia(client, req.params.sesionId?.trim(), req.usuario.id);
    if (error) {
      await client.query('ROLLBACK');
      return res.status(error.status).json(error.cuerpo);
    }
    const turno = errorDeTurno(sesion, req.body.pregunta_id);
    if (turno) {
      await client.query('ROLLBACK');
      return res.status(turno.status).json(turno.cuerpo);
    }
    const indice = sesion.respuestas.length;
    // Solo cuenta la primera vez que se muestra cada pregunta: repetir la llamada no reinicia el reloj.
    if (sesion.indice_mostrado !== indice) {
      await client.query('UPDATE trivia_sesiones SET indice_mostrado = $1, pregunta_mostrada_en = NOW() WHERE id = $2', [
        indice,
        sesion.id,
      ]);
    }
    await client.query('COMMIT');
    return res.json({ indice, segundosPorPregunta: TRIVIA.segundosPorPregunta });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error en mostrarPreguntaTrivia:', err);
    return res.status(500).json({ mensaje: 'Error al mostrar la pregunta de trivia.', error: 'Error al mostrar la pregunta de trivia.' });
  } finally {
    client.release();
  }
}

// POST /trivia/:sesionId/comprobar -> Responde la pregunta que toca (una sola vez y en orden).
// El servidor guarda la opción elegida y mide el tiempo con su propio reloj desde que se mostró.
export async function comprobarRespuestaTrivia(req, res) {
  const client = await pool.connect();
  try {
    const { pregunta_id, opcion_id, opcion_texto } = req.body;
    await client.query('BEGIN');
    const { sesion, error } = await bloquearSesionTrivia(client, req.params.sesionId?.trim(), req.usuario.id);
    if (error) {
      await client.query('ROLLBACK');
      return res.status(error.status).json(error.cuerpo);
    }
    const turno = errorDeTurno(sesion, pregunta_id);
    if (turno) {
      await client.query('ROLLBACK');
      return res.status(turno.status).json(turno.cuerpo);
    }
    const indice = sesion.respuestas.length;

    // Tiempo medido por el servidor: desde que se mostró esta pregunta; si el navegador no avisó,
    // desde la respuesta anterior o desde el inicio de la partida.
    // timestamptz: respondida_en va en UTC (con «Z») y con ::timestamp PostgreSQL descartaría la zona.
    const resTiempo = await client.query(
      `SELECT EXTRACT(EPOCH FROM (NOW() - $1::timestamptz))::float AS segundos`,
      [
        sesion.indice_mostrado === indice && sesion.pregunta_mostrada_en
          ? sesion.pregunta_mostrada_en
          : sesion.respuestas.at(-1)?.respondida_en ?? sesion.iniciada_en,
      ]
    );
    const segundosReales = Math.max(0, Number(resTiempo.rows[0].segundos) || 0);
    const fueraDeTiempo = segundosReales > TRIVIA.segundosPorPregunta + TRIVIA.margenRespuestaSegundos;

    const resPreg = await client.query('SELECT id, explicacion, dificultad FROM preguntas WHERE id = $1', [pregunta_id]);
    const resOps = await client.query('SELECT id, texto, es_correcta FROM opciones WHERE pregunta_id = $1 ORDER BY id ASC', [
      pregunta_id,
    ]);
    const correcta = resOps.rows.find((o) => o.es_correcta) ?? null;
    const elegida = fueraDeTiempo
      ? null
      : opcion_id !== null && opcion_id !== undefined
        ? resOps.rows.find((o) => Number(o.id) === Number(opcion_id)) ?? null
        : opcion_texto !== null && opcion_texto !== undefined
          ? resOps.rows.find((o) => o.texto === opcion_texto) ?? null
          : null;
    const tiempo = elegida
      ? Math.max(TRIVIA.minSegundosPorRespuesta, Math.min(TRIVIA.segundosPorPregunta, segundosReales))
      : TRIVIA.segundosPorPregunta;

    const registro = {
      pregunta_id,
      opcion_id: elegida?.id ?? null,
      es_correcta: Boolean(elegida?.es_correcta),
      tiempo_segundos: Math.round(tiempo * 10) / 10,
      fuera_de_tiempo: fueraDeTiempo,
      respondida_en: new Date().toISOString(),
    };
    await client.query(`UPDATE trivia_sesiones SET respuestas = respuestas || $1::jsonb WHERE id = $2`, [
      JSON.stringify([registro]),
      sesion.id,
    ]);
    await client.query('COMMIT');

    return res.json({
      pregunta_id,
      indice,
      es_correcta: registro.es_correcta,
      fuera_de_tiempo: fueraDeTiempo,
      tiempo_segundos: registro.tiempo_segundos,
      opcion_correcta_id: correcta?.id ?? null,
      opcion_correcta_texto: correcta?.texto ?? null,
      explicacion: resPreg.rows[0]?.explicacion ?? '',
      dificultad: resPreg.rows[0]?.dificultad ?? 'media',
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error en comprobarRespuestaTrivia:', err);
    return res.status(500).json({
      mensaje: 'Error al comprobar la respuesta de trivia.',
      error: 'Error al comprobar la respuesta de trivia.',
    });
  } finally {
    client.release();
  }
}

// POST /puntuaciones -> Valida la sesión de Trivia (repartida por el servidor, un solo envío y tiempos reales),
// corrige las respuestas en PostgreSQL, calcula puntos/aciertos/racha y actualiza el ranking.
export async function guardarPuntuacionTrivia(req, res) {
  const client = await pool.connect();
  try {
    const usuarioId = req.usuario.id;
    const { sesionId, moduloId } = req.body;

    await client.query('BEGIN');

    // 1. Bloquear y validar la sesión (FOR UPDATE evita envíos concurrentes duplicados)
    const { sesion, error } = await bloquearSesionTrivia(client, sesionId, usuarioId);
    if (error) {
      await client.query('ROLLBACK');
      const cuerpo =
        error.status === 409
          ? { mensaje: 'Esta partida de trivia ya ha sido enviada anteriormente.', error: 'Envío duplicado de partida.' }
          : error.cuerpo;
      return res.status(error.status).json(cuerpo);
    }
    if (sesion.modulo_id !== moduloId) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        mensaje: 'El módulo enviado no coincide con el de la partida iniciada.',
        error: 'Módulo no coincide con la sesión.',
      });
    }
    const transcurridoReal = Math.max(0, Number(sesion.transcurrido_segundos) || 0);

    // 2. La partida se puntúa SOLO con lo que el servidor guardó en /trivia/:id/comprobar.
    //    Lo que el navegador mande en "respuestas" se ignora. Las preguntas sin responder cuentan como agotadas.
    const idsRepartidos = sesion.pregunta_ids;
    const preguntaIds = idsRepartidos;
    const guardadas = new Map(sesion.respuestas.map((r) => [r.pregunta_id, r]));
    const respuestas = idsRepartidos.map(
      (id) => guardadas.get(id) ?? { pregunta_id: id, opcion_id: null, tiempo_segundos: TRIVIA.segundosPorPregunta }
    );

    // 3. Cargar las preguntas y sus opciones reales desde PostgreSQL (sin confiar en el cliente)
    const resPreguntas = await client.query(
      `SELECT id, modulo_id, certificacion_id, dificultad, explicacion
       FROM preguntas
       WHERE id = ANY($1::varchar[])
         AND (modulo_id = $2 OR certificacion_id = $2)`,
      [preguntaIds, moduloId]
    );

    const mapaPreguntas = new Map(resPreguntas.rows.map((p) => [p.id, p]));
    const faltantes = preguntaIds.filter((id) => !mapaPreguntas.has(id));
    if (faltantes.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        mensaje: 'Algunas preguntas no existen, no están activas o no pertenecen al módulo indicado.',
        error: `Preguntas inválidas: ${faltantes.join(', ')}`,
      });
    }

    const resOpciones = await client.query(
      `SELECT id, pregunta_id, texto, es_correcta
       FROM opciones
       WHERE pregunta_id = ANY($1::varchar[])
       ORDER BY id ASC`,
      [preguntaIds]
    );

    const opcionesPorPregunta = new Map();
    for (const op of resOpciones.rows) {
      if (!opcionesPorPregunta.has(op.pregunta_id)) {
        opcionesPorPregunta.set(op.pregunta_id, []);
      }
      opcionesPorPregunta.get(op.pregunta_id).push(op);
    }

    // 4. Corregir cada respuesta y calcular puntos, aciertos, fallos y racha en el servidor
    let puntos = 0;
    let aciertos = 0;
    let fallos = 0;
    let rachaActual = 0;
    let rachaMax = 0;
    let segundosAcumulados = 0;
    const detalle = [];

    for (const item of respuestas) {
      const pregunta = mapaPreguntas.get(item.pregunta_id);
      const opciones = opcionesPorPregunta.get(item.pregunta_id) ?? [];
      const opcionCorrecta = opciones.find((o) => o.es_correcta) ?? null;

      const opcionElegida =
        item.opcion_id !== null && item.opcion_id !== undefined
          ? opciones.find((o) => Number(o.id) === Number(item.opcion_id)) ?? null
          : null;
      const esCorrecta = Boolean(opcionElegida?.es_correcta);
      const tiempoUsado = opcionElegida
        ? Math.max(TRIVIA.minSegundosPorRespuesta, Math.min(TRIVIA.segundosPorPregunta, Number(item.tiempo_segundos)))
        : TRIVIA.segundosPorPregunta;
      const segundosRestantes = Math.max(0, TRIVIA.segundosPorPregunta - tiempoUsado);
      segundosAcumulados += tiempoUsado;

      if (esCorrecta) {
        aciertos++;
        rachaActual++;
        if (rachaActual > rachaMax) rachaMax = rachaActual;
      } else {
        fallos++;
        rachaActual = 0;
      }

      const calculo = calcularPuntosTrivia({
        acierto: esCorrecta,
        segundosRestantes,
        racha: rachaActual,
        dificultad: pregunta.dificultad,
      });
      puntos += calculo.total;

      detalle.push({
        pregunta_id: pregunta.id,
        opcion_id: opcionElegida?.id ?? null,
        es_correcta: esCorrecta,
        opcion_correcta_id: opcionCorrecta?.id ?? null,
        opcion_correcta_texto: opcionCorrecta?.texto ?? null,
        explicacion: pregunta.explicacion ?? null,
        tiempo_segundos: Math.round(tiempoUsado * 10) / 10,
        racha: rachaActual,
        ...calculo,
      });
    }

    const segundos = Math.max(Math.round(segundosAcumulados), Math.round(transcurridoReal));

    const resPartida = await client.query(
      `INSERT INTO partidas (usuario_id, modulo_id, modo, aciertos, fallos, puntos_obtenidos, racha_max, tiempo_segundos, finalizada)
       VALUES ($1, $2, 'trivia', $3, $4, $5, $6, $7, TRUE)
       RETURNING id, modulo_id, puntos_obtenidos, aciertos, fallos, racha_max, tiempo_segundos, fecha`,
      [usuarioId, moduloId, aciertos, fallos, puntos, rachaMax, segundos]
    );
    const partidaId = resPartida.rows[0].id;

    // Marcar la sesión como finalizada (impide cualquier reenvío posterior)
    await client.query(
      `UPDATE trivia_sesiones
       SET finalizada_en = NOW(), partida_id = $1
       WHERE id = $2`,
      [partidaId, sesionId]
    );

    for (const d of detalle) {
      await client.query(
        `INSERT INTO respuestas (partida_id, usuario_id, pregunta_id, opcion_id, es_correcta, puntos_sumados, dominada)
         VALUES ($1, $2, $3, $4, $5, $6, FALSE)`,
        [partidaId, usuarioId, d.pregunta_id, d.opcion_id, d.es_correcta, d.total]
      );
    }

    await client.query(
      `UPDATE usuarios
       SET puntos_totales = puntos_totales + $1,
           racha_actual = $2,
           mejor_racha = GREATEST(mejor_racha, $2)
       WHERE id = $3`,
      [puntos, rachaMax, usuarioId]
    );

    const semanaActual = obtenerTemporadaSemanal();
    await actualizarFilaRanking(client, {
      usuarioId,
      moduloId: null,
      certificacionId: null,
      temporada: 'GLOBAL',
      puntosDelta: puntos,
      sumarPartida: true,
    });
    await actualizarFilaRanking(client, {
      usuarioId,
      moduloId,
      certificacionId: null,
      temporada: 'GLOBAL',
      puntosDelta: puntos,
      sumarPartida: true,
    });
    await actualizarFilaRanking(client, {
      usuarioId,
      moduloId,
      certificacionId: null,
      temporada: semanaActual,
      puntosDelta: puntos,
      sumarPartida: true,
    });

    // Posición en el ranking global con la regla de «mejor partida por módulo»
    const clasificacion = await calcularClasificacion({ tipo: 'global' }, (sql, params) => client.query(sql, params));
    const posicionGlobal = clasificacion.findIndex((f) => Number(f.usuario_id) === Number(usuarioId)) + 1 || null;
    const mejorAnterior = await client.query(
      `SELECT COALESCE(MAX(puntos_obtenidos), 0)::int AS mejor
       FROM partidas
       WHERE usuario_id = $1 AND modulo_id = $2 AND modo = 'trivia' AND finalizada = TRUE AND id <> $3`,
      [usuarioId, moduloId, partidaId]
    );

    await client.query('COMMIT');

    const fila = resPartida.rows[0];
    const partida = {
      id: String(fila.id),
      moduloId: fila.modulo_id,
      puntos: Number(fila.puntos_obtenidos),
      aciertos: Number(fila.aciertos),
      total: Number(fila.aciertos + fila.fallos),
      rachaMax: Number(fila.racha_max),
      segundos: Number(fila.tiempo_segundos),
      fecha: fila.fecha ? new Date(fila.fecha).toISOString() : new Date().toISOString(),
    };

    return res.status(201).json({
      partida,
      posicionGlobal,
      // Si esta partida supera tu mejor marca en el módulo, sube tu puntuación en el ranking.
      mejorMarcaAnterior: mejorAnterior.rows[0].mejor,
      nuevaMejorMarca: Number(fila.puntos_obtenidos) > mejorAnterior.rows[0].mejor,
      detalle,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error en guardarPuntuacionTrivia:', err);
    return res.status(500).json({
      mensaje: 'Error al guardar la puntuación en el servidor',
      error: 'Error al guardar la puntuación en el servidor',
    });
  } finally {
    client.release();
  }
}
