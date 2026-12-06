import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './pool.js';
import { CERTIFICACIONES_CONTENIDO, CERTIFICACIONES_INICIALES } from './certificacionesData.js';

const __filename = fileURLToPath(import.meta.url);

/**
 * Sincroniza las opciones de una pregunta actualizándolas en sitio para preservar
 * los opciones.id y las referencias existentes en la tabla respuestas.
 */
export async function sincronizarOpcionesDePregunta(client, preguntaId, textosOpciones, indiceCorrecta) {
  const existentes = await client.query(
    'SELECT id FROM opciones WHERE pregunta_id = $1 ORDER BY id ASC',
    [preguntaId]
  );

  for (let idx = 0; idx < textosOpciones.length; idx++) {
    const texto = textosOpciones[idx];
    const esCorrecta = idx === indiceCorrecta;
    if (idx < existentes.rows.length) {
      await client.query(
        'UPDATE opciones SET texto = $1, es_correcta = $2 WHERE id = $3',
        [texto, esCorrecta, existentes.rows[idx].id]
      );
    } else {
      await client.query(
        'INSERT INTO opciones (pregunta_id, texto, es_correcta) VALUES ($1, $2, $3)',
        [preguntaId, texto, esCorrecta]
      );
    }
  }

  if (existentes.rows.length > textosOpciones.length) {
    const sobrantes = existentes.rows.slice(textosOpciones.length).map((r) => r.id);
    await client.query('DELETE FROM opciones WHERE id = ANY($1)', [sobrantes]);
  }
}

/**
 * Inserta o actualiza certificaciones, sus temas, preguntas y opciones
 * sin alterar el estado activo/activa ni el progreso de usuarios.
 */
export async function sincronizarCertificaciones(client) {
  for (const cert of CERTIFICACIONES_INICIALES) {
    await client.query(
      `INSERT INTO certificaciones (id, codigo_examen, nombre, proveedor, nivel, tiempo_minutos, nota_aprobado, descripcion, activo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (id) DO UPDATE SET
         codigo_examen = EXCLUDED.codigo_examen,
         nombre = EXCLUDED.nombre,
         proveedor = EXCLUDED.proveedor,
         nivel = EXCLUDED.nivel,
         tiempo_minutos = EXCLUDED.tiempo_minutos,
         nota_aprobado = EXCLUDED.nota_aprobado,
         descripcion = EXCLUDED.descripcion`,
      [
        cert.id,
        cert.codigo_examen,
        cert.nombre,
        cert.proveedor,
        cert.nivel,
        cert.tiempo_minutos,
        cert.nota_aprobado,
        cert.descripcion,
        cert.activo,
      ]
    );
  }

  let totalTemas = 0;
  let totalPreguntas = 0;

  for (const bloque of CERTIFICACIONES_CONTENIDO) {
    const { certificacionId, temas, preguntas } = bloque;

    const mapaTemaPorOrden = {};
    for (let i = 0; i < temas.length; i++) {
      const orden = i + 1;
      const nombre = temas[i];
      const existente = await client.query(
        'SELECT id FROM temas WHERE certificacion_id = $1 AND orden = $2 LIMIT 1',
        [certificacionId, orden]
      );

      if (existente.rowCount > 0) {
        const temaId = existente.rows[0].id;
        await client.query('UPDATE temas SET nombre = $1 WHERE id = $2', [nombre, temaId]);
        mapaTemaPorOrden[orden] = temaId;
      } else {
        const insertado = await client.query(
          `INSERT INTO temas (modulo_id, certificacion_id, orden, nombre)
           VALUES (NULL, $1, $2, $3)
           RETURNING id`,
          [certificacionId, orden, nombre]
        );
        mapaTemaPorOrden[orden] = insertado.rows[0].id;
      }
      totalTemas++;
    }

    for (const p of preguntas) {
      const temaId = mapaTemaPorOrden[p.temaOrden] ?? Object.values(mapaTemaPorOrden)[0];
      await client.query(
        `INSERT INTO preguntas (id, modulo_id, certificacion_id, tema_id, enunciado, codigo, explicacion, dificultad, activa)
         VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, TRUE)
         ON CONFLICT (id) DO UPDATE SET
           modulo_id = NULL,
           certificacion_id = EXCLUDED.certificacion_id,
           tema_id = EXCLUDED.tema_id,
           enunciado = EXCLUDED.enunciado,
           codigo = EXCLUDED.codigo,
           explicacion = EXCLUDED.explicacion,
           dificultad = EXCLUDED.dificultad`,
        [p.id, certificacionId, temaId, p.enunciado, p.codigo ?? null, p.explicacion ?? null, p.dificultad ?? 'media']
      );

      await sincronizarOpcionesDePregunta(client, p.id, p.opciones, p.correcta);
      totalPreguntas++;
    }
  }

  await client.query(`SELECT setval('temas_id_seq', COALESCE((SELECT MAX(id) FROM temas), 1), true)`);
  await client.query(`SELECT setval('opciones_id_seq', COALESCE((SELECT MAX(id) FROM opciones), 1), true)`);

  return { totalTemas, totalPreguntas };
}

async function ejecutarDirecto() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await sincronizarCertificaciones(client);
    await client.query('COMMIT');
    console.log(`✔ Certificaciones sincronizadas: ${res.totalTemas} temas y ${res.totalPreguntas} preguntas cargadas.`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Error sincronizando certificaciones:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  ejecutarDirecto();
}
