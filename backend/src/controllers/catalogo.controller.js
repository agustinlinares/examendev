import { query } from '../db/pool.js';

function barajar(lista) {
  const copia = [...lista];
  for (let i = copia.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copia[i], copia[j]] = [copia[j], copia[i]];
  }
  return copia;
}

const esPreguntaDificil = (p) => p?.dificultad === 'dificil' || Boolean(p?.codigo);

function seleccionarPreguntas(preguntas, cantidad) {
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

// GET /ciclos -> Lista los grados (DAM, DAW, ASIR, SMR)
export async function getCiclos(req, res) {
  try {
    const soloActivos = req.query.todos !== 'true';
    const sql = soloActivos
      ? 'SELECT * FROM ciclos WHERE activo = TRUE ORDER BY id'
      : 'SELECT * FROM ciclos ORDER BY id';
    const resultado = await query(sql);
    return res.json(resultado.rows);
  } catch (err) {
    console.error('Error en getCiclos:', err);
    return res.status(500).json({ error: 'Error al obtener los ciclos' });
  }
}

// GET /modulos -> Lista las asignaturas con sus ciclos, curso (1º o 2º) y sus temas
export async function getModulos(req, res) {
  try {
    const { ciclo, curso, incluir_inactivos } = req.queryValidado;
    const params = [];
    const condiciones = [];

    if (incluir_inactivos !== 'true') {
      condiciones.push('m.activo = TRUE');
    }
    if (ciclo) {
      params.push(ciclo.toLowerCase());
      condiciones.push(`EXISTS (
        SELECT 1 FROM ciclo_modulo cm2
        WHERE cm2.modulo_id = m.id AND cm2.ciclo_id = $${params.length}
      )`);
    }
    if (curso) {
      params.push(curso);
      condiciones.push(`EXISTS (
        SELECT 1 FROM ciclo_modulo cm3
        WHERE cm3.modulo_id = m.id AND cm3.curso = $${params.length}
      )`);
    }

    const whereSql = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';

    const sql = `
      SELECT
        m.id,
        m.nombre,
        m.descripcion,
        m.activo,
        MIN(cm.curso)::int AS curso,
        COALESCE(ARRAY_REMOVE(ARRAY_AGG(DISTINCT UPPER(cm.ciclo_id)), NULL), '{}') AS ciclos,
        (
          SELECT COALESCE(JSON_AGG(JSON_BUILD_OBJECT('id', t.id, 'orden', t.orden, 'nombre', t.nombre) ORDER BY t.orden), '[]'::json)
          FROM temas t
          WHERE t.modulo_id = m.id
        ) AS temas,
        (
          SELECT COUNT(*)::int FROM preguntas p WHERE p.modulo_id = m.id AND p.activa = TRUE
        ) AS total_preguntas
      FROM modulos m
      LEFT JOIN ciclo_modulo cm ON cm.modulo_id = m.id
      ${whereSql}
      GROUP BY m.id
      ORDER BY curso ASC, m.nombre ASC
    `;

    const resultado = await query(sql, params);
    return res.json(resultado.rows);
  } catch (err) {
    console.error('Error en getModulos:', err);
    return res.status(500).json({ error: 'Error al obtener los módulos' });
  }
}

// GET /certificaciones -> Lista las certificaciones con sus temas y total de preguntas activas
export async function getCertificaciones(req, res) {
  try {
    const soloActivas = req.query.todas !== 'true' && req.query.incluir_inactivas !== 'true';
    const whereSql = soloActivas ? 'WHERE c.activo = TRUE' : '';
    const sql = `
      SELECT
        c.*,
        (
          SELECT COALESCE(
            JSON_AGG(JSON_BUILD_OBJECT('id', t.id, 'orden', t.orden, 'nombre', t.nombre) ORDER BY t.orden),
            '[]'::json
          )
          FROM temas t
          WHERE t.certificacion_id = c.id
        ) AS temas,
        (
          SELECT COUNT(*)::int FROM preguntas p WHERE p.certificacion_id = c.id AND p.activa = TRUE
        ) AS total_preguntas
      FROM certificaciones c
      ${whereSql}
      ORDER BY c.proveedor, c.codigo_examen
    `;
    const resultado = await query(sql);
    return res.json(resultado.rows);
  } catch (err) {
    console.error('Error en getCertificaciones:', err);
    return res.status(500).json({ error: 'Error al obtener las certificaciones' });
  }
}

// GET /temas -> Lista los temas de un módulo o de una certificación
export async function getTemas(req, res) {
  try {
    const modulo_id = req.query.modulo_id || req.query.moduloId;
    const certificacion_id = req.query.certificacion_id || req.query.certificacionId;
    if (modulo_id) {
      const resultado = await query(
        'SELECT id, modulo_id, orden, nombre FROM temas WHERE modulo_id = $1 ORDER BY orden ASC',
        [modulo_id]
      );
      return res.json(resultado.rows);
    }
    if (certificacion_id) {
      const resultado = await query(
        'SELECT id, certificacion_id, orden, nombre FROM temas WHERE certificacion_id = $1 ORDER BY orden ASC',
        [certificacion_id]
      );
      return res.json(resultado.rows);
    }
    const resultado = await query('SELECT * FROM temas ORDER BY modulo_id, certificacion_id, orden ASC');
    return res.json(resultado.rows);
  } catch (err) {
    console.error('Error en getTemas:', err);
    return res.status(500).json({ error: 'Error al obtener los temas' });
  }
}

// GET /preguntas -> Devuelve preguntas activas con opciones barajadas.
// En modo 'trivia', NUNCA envía respuesta correcta ni explicación para que corrija el servidor.
export async function getPreguntas(req, res) {
  try {
    const q = req.queryValidado;
    const moduloId = q.modulo_id || q.moduloId || null;
    const certificacionId = q.certificacion_id || q.certificacionId || null;
    const temaId = q.tema_id || q.temaId || null;
    const temaIdx = q.tema ?? null;
    const modo = q.modo;
    const cantidad = q.cantidad;
    const listaIds = q.ids
      ? q.ids.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 100)
      : null;

    const params = [];
    const condiciones = [
      'p.activa = TRUE',
      '(p.modulo_id IS NULL OR m.activo = TRUE)',
      '(p.certificacion_id IS NULL OR c.activo = TRUE)',
    ];

    if (moduloId) {
      params.push(moduloId);
      condiciones.push(`p.modulo_id = $${params.length}`);
    }
    if (certificacionId) {
      params.push(certificacionId);
      condiciones.push(`p.certificacion_id = $${params.length}`);
    }
    if (temaId) {
      params.push(temaId);
      condiciones.push(`p.tema_id = $${params.length}`);
    } else if (temaIdx !== null && temaIdx !== undefined) {
      params.push(temaIdx + 1);
      condiciones.push(`t.orden = $${params.length}`);
    }
    if (listaIds && listaIds.length > 0) {
      params.push(listaIds);
      condiciones.push(`p.id = ANY($${params.length})`);
    } else if (modo === 'repaso' && req.usuario?.id) {
      params.push(req.usuario.id);
      condiciones.push(`EXISTS (
        SELECT 1 FROM respuestas r
        WHERE r.pregunta_id = p.id
          AND r.usuario_id = $${params.length}
          AND r.es_correcta = FALSE
          AND r.dominada = FALSE
      )`);
    }

    const sql = `
      SELECT
        p.id,
        p.modulo_id,
        p.certificacion_id,
        p.tema_id,
        (t.orden - 1)::int AS tema,
        t.nombre AS tema_nombre,
        p.enunciado,
        p.codigo,
        p.explicacion,
        p.dificultad,
        (
          SELECT JSON_AGG(
            JSON_BUILD_OBJECT('id', o.id, 'texto', o.texto, 'es_correcta', o.es_correcta)
            ORDER BY o.id ASC
          )
          FROM opciones o
          WHERE o.pregunta_id = p.id
        ) AS opciones
      FROM preguntas p
      JOIN temas t ON t.id = p.tema_id
      LEFT JOIN modulos m ON m.id = p.modulo_id
      LEFT JOIN certificaciones c ON c.id = p.certificacion_id
      WHERE ${condiciones.join(' AND ')}
    `;

    const resultado = await query(sql, params);
    const seleccionadas = seleccionarPreguntas(resultado.rows, cantidad);
    const esTrivia = modo === 'trivia';

    const formateadas = seleccionadas.map((fila) => {
      const opcionesBarajadas = barajar(Array.isArray(fila.opciones) ? fila.opciones : []);
      const idxCorrecta = opcionesBarajadas.findIndex((o) => o.es_correcta);
      const opcionCorrecta = idxCorrecta >= 0 ? opcionesBarajadas[idxCorrecta] : null;

      const base = {
        id: fila.id,
        modulo_id: fila.modulo_id,
        moduloId: fila.modulo_id,
        certificacion_id: fila.certificacion_id,
        certificacionId: fila.certificacion_id,
        tema_id: fila.tema_id,
        tema: fila.tema,
        tema_nombre: fila.tema_nombre,
        enunciado: fila.enunciado,
        codigo: fila.codigo ?? null,
        dificultad: fila.dificultad,
        opciones: opcionesBarajadas.map((o) => ({ id: o.id, texto: o.texto })),
      };

      if (!esTrivia) {
        base.explicacion = fila.explicacion ?? null;
        base.correcta = idxCorrecta >= 0 ? idxCorrecta : 0;
        base.opcion_correcta_id = opcionCorrecta?.id ?? null;
      }

      return base;
    });

    return res.json(formateadas);
  } catch (err) {
    console.error('Error en getPreguntas:', err);
    return res.status(500).json({ error: 'Error al obtener las preguntas del test' });
  }
}

// POST /preguntas/:id/comprobar -> Comprueba una respuesta en vivo contra PostgreSQL (para Trivia sin filtrar respuestas)
export async function comprobarPregunta(req, res) {
  try {
    const preguntaId = req.params.id?.trim();
    if (!preguntaId) {
      return res.status(400).json({ error: 'ID de pregunta no válido' });
    }

    const resPreg = await query(
      `SELECT p.id, p.explicacion, p.dificultad, p.codigo
       FROM preguntas p
       WHERE p.id = $1 AND p.activa = TRUE`,
      [preguntaId]
    );
    if (resPreg.rowCount === 0) {
      return res.status(404).json({ error: 'Pregunta no encontrada' });
    }

    const resOps = await query(
      'SELECT id, texto, es_correcta FROM opciones WHERE pregunta_id = $1',
      [preguntaId]
    );

    const opId = req.body.opcion_id ?? req.body.opcionId ?? null;
    const texto = req.body.texto ?? null;
    const elegida =
      opId != null
        ? resOps.rows.find((o) => Number(o.id) === Number(opId)) ?? null
        : resOps.rows.find((o) => o.texto === texto) ?? null;

    const correcta = resOps.rows.find((o) => o.es_correcta) ?? null;
    const preg = resPreg.rows[0];

    return res.json({
      pregunta_id: preg.id,
      es_correcta: Boolean(elegida?.es_correcta),
      opcion_elegida_id: elegida?.id ?? null,
      opcion_correcta_id: correcta?.id ?? null,
      explicacion: preg.explicacion ?? null,
      dificultad: preg.dificultad,
      tiene_codigo: Boolean(preg.codigo),
    });
  } catch (err) {
    console.error('Error en comprobarPregunta:', err);
    return res.status(500).json({ error: 'Error al comprobar la respuesta' });
  }
}

// GET /catalogo-completo -> Devuelve ciclos, módulos y preguntas activas desde PostgreSQL
export async function getCatalogoCompleto(_req, res) {
  try {
    const resCiclos = await query('SELECT id, sigla, nombre, grado FROM ciclos WHERE activo = TRUE ORDER BY id');
    const resModulos = await query(`
      SELECT
        m.id,
        m.nombre,
        m.descripcion,
        m.hoja_ruta_md AS "hojaRutaMarkdown",
        MIN(cm.curso)::int AS curso,
        COALESCE(ARRAY_REMOVE(ARRAY_AGG(DISTINCT UPPER(cm.ciclo_id)), NULL), '{}') AS ciclos,
        (
          SELECT COALESCE(JSON_AGG(t.nombre ORDER BY t.orden), '[]'::json)
          FROM temas t
          WHERE t.modulo_id = m.id
        ) AS temas,
        (
          SELECT COUNT(*)::int FROM preguntas p WHERE p.modulo_id = m.id AND p.activa = TRUE
        ) AS total_preguntas
      FROM modulos m
      LEFT JOIN ciclo_modulo cm ON cm.modulo_id = m.id
      WHERE m.activo = TRUE
      GROUP BY m.id
      ORDER BY curso ASC, m.nombre ASC
    `);

    const resPreguntas = await query(`
      SELECT
        p.id,
        p.modulo_id AS "moduloId",
        p.certificacion_id AS "certificacionId",
        (t.orden - 1)::int AS tema,
        p.enunciado,
        p.codigo,
        p.dificultad,
        p.explicacion,
        (
          SELECT JSON_AGG(o.texto ORDER BY o.id ASC)
          FROM opciones o
          WHERE o.pregunta_id = p.id
        ) AS opciones,
        (
          SELECT COALESCE(
            (
              SELECT idx - 1
              FROM (
                SELECT o2.es_correcta, ROW_NUMBER() OVER (ORDER BY o2.id ASC)::int AS idx
                FROM opciones o2
                WHERE o2.pregunta_id = p.id
              ) sub
              WHERE sub.es_correcta = TRUE
              LIMIT 1
            ),
            0
          )
        )::int AS correcta
      FROM preguntas p
      JOIN temas t ON t.id = p.tema_id
      LEFT JOIN modulos m ON m.id = p.modulo_id
      LEFT JOIN certificaciones c ON c.id = p.certificacion_id
      WHERE p.activa = TRUE
        AND (p.modulo_id IS NULL OR m.activo = TRUE)
        AND (p.certificacion_id IS NULL OR c.activo = TRUE)
      ORDER BY p.id ASC
    `);

    const preguntasPorModulo = {};
    for (const row of resPreguntas.rows) {
      // Las de certificaciones no tienen módulo: se agrupan por su certificación.
      const clave = row.moduloId ?? row.certificacionId;
      if (!clave) continue;
      if (!preguntasPorModulo[clave]) preguntasPorModulo[clave] = [];
      preguntasPorModulo[clave].push(row);
    }

    return res.json({
      ciclos: resCiclos.rows,
      modulos: resModulos.rows,
      preguntasPorModulo,
    });
  } catch (err) {
    console.error('Error en getCatalogoCompleto:', err);
    return res.status(500).json({ error: 'Error al cargar el catálogo desde PostgreSQL' });
  }
}
