/**
 * Pruebas de la tarea 4 (partida de trivia controlada por el servidor) y tarea 15 (DELETE /api/auth/me).
 * Ejecutar con: node src/tests/trivia-y-cuenta.test.mjs (requiere servidor activo y PostgreSQL).
 *  [1] POST /preguntas/:id/comprobar exige sesión (401 sin token).
 *  [2] POST /trivia/iniciar reparte preguntas sin respuestas y guarda la hora de inicio.
 *  [3] POST /puntuaciones exige sesionId, rechaza envíos demasiado rápidos, calcula puntos y bloquea duplicados (409).
 *  [4] POST /trivia/iniciar limita las partidas por minuto por usuario (429).
 *  [5] DELETE /api/auth/me exige sesión y elimina la cuenta del propio usuario.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { pool, query } from '../db/pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKEND = path.resolve(__dirname, '../..');
dotenv.config({ path: path.join(BACKEND, '.env') });

const BASE_URL = process.env.TEST_BASE_URL || `http://127.0.0.1:${process.env.PORT || 3000}`;

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, ruta, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${ruta}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function run() {
  const sufijo = Date.now().toString(36);
  const email = `trivia_test_${sufijo}@examendev.local`;
  const pass = 'TriviaPass12345';
  let userId = null;

  try {
    // Elegir un módulo con preguntas activas
    const resMod = await query(`
      SELECT p.modulo_id, p.id AS pregunta_id
      FROM preguntas p
      JOIN modulos m ON m.id = p.modulo_id
      WHERE p.activa = TRUE AND m.activo = TRUE
      ORDER BY p.id LIMIT 1
    `);
    assert.ok(resMod.rowCount > 0, 'Hace falta al menos un módulo con preguntas activas');
    const moduloId = resMod.rows[0].modulo_id;
    const algunaPreguntaId = resMod.rows[0].pregunta_id;

    // [1] POST /preguntas/:id/comprobar sin sesión -> 401
    const sinSesionComprobar = await api('POST', `/preguntas/${algunaPreguntaId}/comprobar`, {
      body: { texto: 'cualquiera' },
    });
    assert.equal(sinSesionComprobar.status, 401, 'POST /preguntas/:id/comprobar debe exigir sesión');
    console.log('✔ [1] POST /preguntas/:id/comprobar exige sesión (401)');

    // Registrar usuario de prueba
    const reg = await api('POST', '/auth/register', {
      body: { nick: `triv_${sufijo}`, email, password: pass },
    });
    assert.equal(reg.status, 201, `Registro falló: ${JSON.stringify(reg.data)}`);
    userId = reg.data.usuario.id;
    const token = reg.data.token;

    // [2] POST /trivia/iniciar reparte preguntas sin respuesta correcta ni explicación
    const inicio1 = await api('POST', '/trivia/iniciar', {
      token,
      body: { moduloId, cantidad: 3 },
    });
    assert.equal(inicio1.status, 201, `POST /trivia/iniciar falló: ${JSON.stringify(inicio1.data)}`);
    assert.ok(inicio1.data.sesionId, 'Debe devolver sesionId');
    assert.ok(inicio1.data.iniciadaEn, 'Debe devolver iniciadaEn');
    assert.ok(Array.isArray(inicio1.data.preguntas) && inicio1.data.preguntas.length >= 1, 'Debe repartir preguntas');
    for (const p of inicio1.data.preguntas) {
      assert.equal(p.correcta, undefined, 'No debe incluir el índice correcta');
      assert.equal(p.explicacion, undefined, 'No debe incluir explicacion');
      assert.equal(p.opcion_correcta_id, undefined, 'No debe incluir opcion_correcta_id');
    }
    console.log('✔ [2] POST /trivia/iniciar reparte preguntas sin respuestas y guarda hora de inicio');

    const { sesionId, preguntas } = inicio1.data;

    const textoCorrecto = async (preguntaId) =>
      (await query('SELECT texto FROM opciones WHERE pregunta_id = $1 AND es_correcta = TRUE', [preguntaId])).rows[0].texto;
    const textoIncorrecto = async (preguntaId) =>
      (await query('SELECT texto FROM opciones WHERE pregunta_id = $1 AND es_correcta = FALSE LIMIT 1', [preguntaId])).rows[0].texto;

    // [3a] POST /puntuaciones sin sesionId -> 400
    const sinSesionId = await api('POST', '/puntuaciones', { token, body: { moduloId } });
    assert.equal(sinSesionId.status, 400, 'POST /puntuaciones sin sesionId debe dar 400');

    // [3b] Las preguntas se responden en orden: comprobar la segunda antes que la primera -> 409
    const fueraDeTurno = await api('POST', `/trivia/${sesionId}/comprobar`, {
      token,
      body: { pregunta_id: preguntas[1].id, opcion_texto: preguntas[1].opciones[0] },
    });
    assert.equal(fueraDeTurno.status, 409, `Responder fuera de turno debe dar 409 (devolvió ${fueraDeTurno.status})`);

    // [3c] Mostrar la primera, esperar y responderla bien: el servidor mide el tiempo con su reloj
    assert.equal((await api('POST', `/trivia/${sesionId}/mostrar`, { token, body: { pregunta_id: preguntas[0].id } })).status, 200);
    await esperar(700);
    const comp = await api('POST', `/trivia/${sesionId}/comprobar`, {
      token,
      body: { pregunta_id: preguntas[0].id, opcion_texto: await textoCorrecto(preguntas[0].id) },
    });
    assert.equal(comp.status, 200, `Comprobar respuesta falló: ${JSON.stringify(comp.data)}`);
    assert.equal(comp.data.es_correcta, true);
    assert.ok(comp.data.tiempo_segundos >= 0.6, `El tiempo lo mide el servidor (${comp.data.tiempo_segundos} s)`);

    // [3d] Cada pregunta se responde una sola vez -> 409 al repetir
    const repetida = await api('POST', `/trivia/${sesionId}/comprobar`, {
      token,
      body: { pregunta_id: preguntas[0].id, opcion_texto: await textoCorrecto(preguntas[0].id) },
    });
    assert.equal(repetida.status, 409, 'Responder dos veces la misma pregunta debe dar 409');

    // [3g] Si el navegador no avisa con /mostrar, el tiempo se cuenta desde la respuesta anterior
    //      (respondida_en en UTC): no debe salir fuera de tiempo por la zona horaria de PostgreSQL.
    const sinMostrar = await api('POST', `/trivia/${sesionId}/comprobar`, {
      token,
      body: { pregunta_id: preguntas[1].id, opcion_texto: await textoIncorrecto(preguntas[1].id) },
    });
    assert.equal(sinMostrar.status, 200, `Comprobar sin /mostrar falló: ${JSON.stringify(sinMostrar.data)}`);
    assert.equal(sinMostrar.data.fuera_de_tiempo, false, `Sin /mostrar no debe contar como fuera de tiempo (${sinMostrar.data.tiempo_segundos} s)`);
    assert.ok(sinMostrar.data.tiempo_segundos < 10, `Tiempo desde la respuesta anterior (${sinMostrar.data.tiempo_segundos} s)`);

    // [3e] Al cerrar la partida, lo que mande el navegador se ignora: la pregunta sin responder
    //      cuenta como agotada aunque el cliente diga que las acertó todas en 0 segundos.
    const respuestasFalsas = [];
    for (const p of preguntas) {
      respuestasFalsas.push({ pregunta_id: p.id, opcion_texto: await textoCorrecto(p.id), tiempo_segundos: 0 });
    }
    const envioOk = await api('POST', '/puntuaciones', { token, body: { sesionId, moduloId, respuestas: respuestasFalsas } });
    assert.equal(envioOk.status, 201, `Envío válido falló: ${JSON.stringify(envioOk.data)}`);
    assert.equal(envioOk.data.partida.aciertos, 1, 'Solo cuenta el acierto que el servidor registró');
    assert.equal(envioOk.data.partida.total, preguntas.length);
    assert.ok(envioOk.data.detalle[0].tiempo_segundos >= 0.6, 'El tiempo es el medido por el servidor, no el declarado');
    const puntosPartida1 = envioOk.data.partida.puntos;

    // [3f] Reenvío de la misma sesionId -> 409
    const duplicado = await api('POST', '/puntuaciones', { token, body: { sesionId, moduloId } });
    assert.equal(duplicado.status, 409, 'Un segundo envío de la misma partida debe devolver 409');
    console.log('✔ [3] Trivia: respuestas en orden y una sola vez, tiempo medido por el servidor (también sin /mostrar) y sin reenvíos (409)');

    // [4] Ranking: cada módulo cuenta solo la mejor partida (jugar una peor no suma)
    const inicio2 = await api('POST', '/trivia/iniciar', { token, body: { moduloId, cantidad: 2 } });
    assert.equal(inicio2.status, 201, '2ª partida en el minuto debe permitirse');
    const s2 = inicio2.data;
    for (const p of s2.preguntas) {
      await api('POST', `/trivia/${s2.sesionId}/mostrar`, { token, body: { pregunta_id: p.id } });
      await api('POST', `/trivia/${s2.sesionId}/comprobar`, { token, body: { pregunta_id: p.id, opcion_texto: await textoIncorrecto(p.id) } });
    }
    const envio2 = await api('POST', '/puntuaciones', { token, body: { sesionId: s2.sesionId, moduloId } });
    assert.equal(envio2.status, 201);
    assert.equal(envio2.data.partida.puntos, 0, 'Una partida sin aciertos da 0 puntos');
    const ranking = await api('GET', `/ranking?tipo=modulo&modulo_id=${moduloId}`, { token });
    assert.equal(ranking.status, 200);
    assert.equal(ranking.data.miPosicion?.puntos, puntosPartida1, 'En el ranking cuenta la mejor partida del módulo, no la suma');
    assert.equal(ranking.data.miPosicion?.partidas, 2);
    console.log('✔ [4] El ranking cuenta la mejor partida de cada módulo');

    // [5] Límite de partidas de trivia por minuto (ya hicimos 2; la 3ª pasa, la 4ª da 429)
    const inicio3 = await api('POST', '/trivia/iniciar', { token, body: { moduloId, cantidad: 2 } });
    assert.equal(inicio3.status, 201, '3ª partida en el minuto debe permitirse');
    const inicio4 = await api('POST', '/trivia/iniciar', { token, body: { moduloId, cantidad: 2 } });
    assert.equal(inicio4.status, 429, `4ª partida en el mismo minuto debe devolver 429 (devolvió ${inicio4.status})`);
    console.log('✔ [5] POST /trivia/iniciar limita a 3 partidas por minuto por usuario (429)');

    // [7] Las rutas de estudio no admiten partidas de trivia (el ranking solo cuenta las de /puntuaciones)
    const preguntaEstudio = { id: preguntas[0].id, opciones: preguntas[0].opciones, correcta: 0 };
    const intentoTrivia = await api('POST', '/progreso/intento', {
      token,
      body: { moduloId, modo: 'trivia', preguntas: [preguntaEstudio], respuestas: [0], segundos: 5 },
    });
    assert.equal(intentoTrivia.status, 400, `POST /progreso/intento con modo trivia debe dar 400 (devolvió ${intentoTrivia.status})`);
    const partidaTrivia = await api('POST', '/partidas', { token, body: { modulo_id: moduloId, modo: 'trivia' } });
    assert.equal(partidaTrivia.status, 400, `POST /partidas con modo trivia debe dar 400 (devolvió ${partidaTrivia.status})`);
    const demasiadas = await api('POST', '/progreso/intento', {
      token,
      body: { moduloId, modo: 'practica', preguntas: Array(201).fill(preguntaEstudio), respuestas: Array(201).fill(0), segundos: 5 },
    });
    assert.equal(demasiadas.status, 400, 'POST /progreso/intento con más de 200 preguntas debe dar 400');
    const intentoPractica = await api('POST', '/progreso/intento', {
      token,
      body: { moduloId, modo: 'practica', preguntas: [preguntaEstudio], respuestas: [null], segundos: 5 },
    });
    assert.equal(intentoPractica.status, 201, `Un intento de práctica normal debe guardarse: ${JSON.stringify(intentoPractica.data)}`);
    console.log('✔ [7] /progreso/intento y /partidas rechazan modo trivia y limitan el tamaño del test');

    // [6] DELETE /api/auth/me
    const borrarSinToken = await api('DELETE', '/api/auth/me');
    assert.equal(borrarSinToken.status, 401, 'DELETE /api/auth/me sin token debe devolver 401');

    const borrarOk = await api('DELETE', '/api/auth/me', { token });
    assert.equal(borrarOk.status, 200, `DELETE /api/auth/me falló: ${JSON.stringify(borrarOk.data)}`);
    assert.equal(borrarOk.data.ok, true);
    userId = null; // ya borrado

    const yoTrasBorrar = await api('GET', '/api/auth/me', { token });
    assert.equal(yoTrasBorrar.status, 401, 'Tras borrar la cuenta, el token antiguo debe devolver 401');
    console.log('✔ [6] DELETE /api/auth/me elimina la cuenta y sus datos asociados');

    console.log('\n🎉 PRUEBAS DE TRIVIA Y BORRADO DE CUENTA SUPERADAS.');
  } finally {
    if (userId) await query('DELETE FROM usuarios WHERE id = $1', [Number(userId)]).catch(() => {});
    await pool.end();
  }
}

run().catch((err) => {
  console.error('❌ FALLO EN PRUEBAS:', err);
  process.exit(1);
});
