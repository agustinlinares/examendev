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

    // [3a] POST /puntuaciones sin sesionId -> 400
    const sinSesionId = await api('POST', '/puntuaciones', {
      token,
      body: {
        moduloId,
        respuestas: [{ pregunta_id: preguntas[0].id, opcion_texto: preguntas[0].opciones[0], tiempo_segundos: 2 }],
      },
    });
    assert.equal(sinSesionId.status, 400, 'POST /puntuaciones sin sesionId debe dar 400');

    // [3b] Envío instantáneo (< 0.3s por respuesta) con 3 respuestas -> 400
    const demasiadoRapido = await api('POST', '/puntuaciones', {
      token,
      body: {
        sesionId,
        moduloId,
        respuestas: preguntas.map((p) => ({
          pregunta_id: p.id,
          opcion_texto: p.opciones[0],
          tiempo_segundos: 0,
        })),
      },
    });
    assert.equal(demasiadoRapido.status, 400, `Envío instantáneo debe dar 400, devolvió ${demasiadoRapido.status}`);

    // Comprobar en vivo la primera pregunta con POST /trivia/:sesionId/comprobar
    const comp = await api('POST', `/trivia/${sesionId}/comprobar`, {
      token,
      body: { pregunta_id: preguntas[0].id, opcion_texto: preguntas[0].opciones[0] },
    });
    assert.equal(comp.status, 200, `Comprobar respuesta falló: ${JSON.stringify(comp.data)}`);
    assert.ok(comp.data.opcion_correcta_texto, 'Debe devolver la opción correcta al comprobar');

    // Esperar > 1s para cumplir el tiempo mínimo humano de 3 preguntas (0.9s)
    await esperar(1100);

    // [3c] Envío válido -> 201 y cálculo en servidor
    const envioOk = await api('POST', '/puntuaciones', {
      token,
      body: {
        sesionId,
        moduloId,
        respuestas: preguntas.map((p, idx) => ({
          pregunta_id: p.id,
          opcion_texto: idx === 0 ? comp.data.opcion_correcta_texto : p.opciones[0],
          tiempo_segundos: 0, // El servidor debe aplicar suelo mínimo (0.5s), nunca aceptar 0
        })),
      },
    });
    assert.equal(envioOk.status, 201, `Envío válido falló: ${JSON.stringify(envioOk.data)}`);
    assert.ok(envioOk.data.partida?.puntos >= 100, 'Debe calcular puntos por el acierto confirmado');
    assert.ok(envioOk.data.detalle[0].tiempo_segundos >= 0.5, 'No debe aceptar tiempo 0');

    // [3d] Reenvío de la misma sesionId -> 409
    const duplicado = await api('POST', '/puntuaciones', {
      token,
      body: {
        sesionId,
        moduloId,
        respuestas: [{ pregunta_id: preguntas[0].id, opcion_texto: comp.data.opcion_correcta_texto, tiempo_segundos: 2 }],
      },
    });
    assert.equal(duplicado.status, 409, 'Un segundo envío de la misma partida debe devolver 409');
    console.log('✔ [3] POST /puntuaciones valida sesionId, tiempo mínimo, calcula puntos y bloquea duplicados (409)');

    // [4] Límite de partidas de trivia por minuto (ya hicimos 1; la 2ª y 3ª pasan, la 4ª da 429)
    const inicio2 = await api('POST', '/trivia/iniciar', { token, body: { moduloId, cantidad: 2 } });
    assert.equal(inicio2.status, 201, '2ª partida en el minuto debe permitirse');
    const inicio3 = await api('POST', '/trivia/iniciar', { token, body: { moduloId, cantidad: 2 } });
    assert.equal(inicio3.status, 201, '3ª partida en el minuto debe permitirse');
    const inicio4 = await api('POST', '/trivia/iniciar', { token, body: { moduloId, cantidad: 2 } });
    assert.equal(inicio4.status, 429, `4ª partida en el mismo minuto debe devolver 429 (devolvió ${inicio4.status})`);
    console.log('✔ [4] POST /trivia/iniciar limita a 3 partidas por minuto por usuario (429)');

    // [5] DELETE /api/auth/me
    const borrarSinToken = await api('DELETE', '/api/auth/me');
    assert.equal(borrarSinToken.status, 401, 'DELETE /api/auth/me sin token debe devolver 401');

    const borrarOk = await api('DELETE', '/api/auth/me', { token });
    assert.equal(borrarOk.status, 200, `DELETE /api/auth/me falló: ${JSON.stringify(borrarOk.data)}`);
    assert.equal(borrarOk.data.ok, true);
    userId = null; // ya borrado

    const yoTrasBorrar = await api('GET', '/api/auth/me', { token });
    assert.equal(yoTrasBorrar.status, 401, 'Tras borrar la cuenta, el token antiguo debe devolver 401');
    console.log('✔ [5] DELETE /api/auth/me elimina la cuenta y sus datos asociados');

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
