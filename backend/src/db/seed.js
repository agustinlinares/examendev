import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { pool } from './pool.js';
import { cargarTemariosMarkdown } from './generate-sql.js';
import { sincronizarCertificaciones, sincronizarOpcionesDePregunta } from './seedCertificaciones.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function ensureDatabaseExists() {
  try {
    await pool.query('SELECT 1');
    return;
  } catch (err) {
    if (err?.code !== '3D000') throw err;
  }

  const dbUrl = new URL(process.env.DATABASE_URL);
  const dbName = dbUrl.pathname.replace(/^\//, '');
  dbUrl.pathname = '/postgres';

  const adminClient = new pg.Client({ connectionString: dbUrl.toString() });
  await adminClient.connect();
  try {
    const res = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (res.rowCount === 0) {
      console.log(`Creando la base de datos "${dbName}" en PostgreSQL...`);
      await adminClient.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
      console.log(`✔ Base de datos "${dbName}" creada.`);
    }
  } finally {
    await adminClient.end();
  }
}

async function cargarDatosIniciales() {
  try {
    const data = await import('../../../frontend/src/data/index.js');
    const temariosMd = await cargarTemariosMarkdown();
    return {
      ciclos: data.CICLOS,
      modulos: data.MODULOS,
      preguntasPorModulo: data.PREGUNTAS,
      temariosMd,
    };
  } catch {
    const raw = await fs.readFile(path.join(__dirname, 'seed_global.json'), 'utf-8');
    const json = JSON.parse(raw);
    const temariosMd = {};
    for (const m of json.modulos ?? []) {
      if (m.hojaRutaMarkdown) temariosMd[m.id] = m.hojaRutaMarkdown;
    }
    return {
      ciclos: json.ciclos ?? [],
      modulos: json.modulos ?? [],
      preguntasPorModulo: json.preguntasPorModulo ?? {},
      temariosMd,
    };
  }
}

export async function seed({ cerrarPool = true } = {}) {
  try {
    await ensureDatabaseExists();
  } catch (err) {
    if (err?.code === 'ECONNREFUSED') {
      console.warn('\n⚠️  PostgreSQL no está encendido ahora mismo.');
      console.warn('   Inicia PostgreSQL y vuelve a ejecutar: npm run seed\n');
      if (cerrarPool) await pool.end();
      return;
    }
    throw err;
  }

  const { ciclos, modulos, preguntasPorModulo, temariosMd } = await cargarDatosIniciales();
  const client = await pool.connect();

  try {
    console.log('Actualizando catálogo de temarios y preguntas en PostgreSQL (conservando progreso y visibilidad)...');
    await client.query('BEGIN');

    // 1. Asegurar esquema de tablas
    const schemaSql = await fs.readFile(path.join(__dirname, 'schema.sql'), 'utf-8');
    await client.query(schemaSql);

    // 2. Actualizar/Insertar Ciclos
    for (const c of ciclos) {
      await client.query(
        `INSERT INTO ciclos (id, sigla, nombre, grado, activo)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (id) DO UPDATE SET
           sigla = EXCLUDED.sigla,
           nombre = EXCLUDED.nombre,
           grado = EXCLUDED.grado`,
        [c.id, c.sigla, c.nombre, c.grado]
      );
    }
    console.log(`✔ ${ciclos.length} ciclos sincronizados.`);

    // 3. Actualizar/Insertar Módulos, Ciclo-Módulo y Temas por clave natural (modulo_id, orden)
    const mapaTemasPorModulo = {};
    let totalTemasModulos = 0;

    for (const m of modulos) {
      await client.query(
        `INSERT INTO modulos (id, nombre, descripcion, hoja_ruta_md, activo)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (id) DO UPDATE SET
           nombre = EXCLUDED.nombre,
           descripcion = EXCLUDED.descripcion,
           hoja_ruta_md = EXCLUDED.hoja_ruta_md`,
        [m.id, m.nombre, m.descripcion, temariosMd[m.id] ?? null]
      );

      for (const siglaCiclo of m.ciclos ?? []) {
        await client.query(
          `INSERT INTO ciclo_modulo (ciclo_id, modulo_id, curso)
           VALUES ($1, $2, $3)
           ON CONFLICT (ciclo_id, modulo_id) DO UPDATE SET curso = EXCLUDED.curso`,
          [siglaCiclo.toLowerCase(), m.id, m.curso]
        );
      }

      mapaTemasPorModulo[m.id] = [];
      for (let idx = 0; idx < (m.temas ?? []).length; idx++) {
        const orden = idx + 1;
        const nombreTema = m.temas[idx];
        const resTema = await client.query(
          `INSERT INTO temas (modulo_id, certificacion_id, orden, nombre)
           VALUES ($1, NULL, $2, $3)
           ON CONFLICT (modulo_id, orden) WHERE modulo_id IS NOT NULL
           DO UPDATE SET nombre = EXCLUDED.nombre
           RETURNING id`,
          [m.id, orden, nombreTema]
        );
        mapaTemasPorModulo[m.id].push({
          id: resTema.rows[0].id,
          orden,
          nombre: nombreTema,
        });
        totalTemasModulos++;
      }
    }
    console.log(`✔ ${modulos.length} módulos y ${totalTemasModulos} temas sincronizados.`);

    // 4. Actualizar/Insertar Preguntas y Opciones de módulos (sin pisar 'activa' de preguntas ocultas)
    let totalPreguntas = 0;
    for (const [moduloId, listaPreguntas] of Object.entries(preguntasPorModulo)) {
      const temasDelModulo = mapaTemasPorModulo[moduloId];
      if (!temasDelModulo?.length) continue;

      for (let i = 0; i < listaPreguntas.length; i++) {
        const p = listaPreguntas[i];

        let temaElegido = temasDelModulo[i % temasDelModulo.length];
        if (typeof p.tema === 'number' && temasDelModulo[p.tema]) {
          temaElegido = temasDelModulo[p.tema];
        } else if (typeof p.tema === 'string') {
          const encontrado = temasDelModulo.find(
            (t) => t.nombre.toLowerCase() === p.tema.toLowerCase()
          );
          if (encontrado) temaElegido = encontrado;
        }

        await client.query(
          `INSERT INTO preguntas (id, modulo_id, certificacion_id, tema_id, enunciado, codigo, explicacion, dificultad, activa)
           VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, TRUE)
           ON CONFLICT (id) DO UPDATE SET
             modulo_id = EXCLUDED.modulo_id,
             certificacion_id = NULL,
             tema_id = EXCLUDED.tema_id,
             enunciado = EXCLUDED.enunciado,
             codigo = EXCLUDED.codigo,
             explicacion = EXCLUDED.explicacion,
             dificultad = EXCLUDED.dificultad`,
          [
            p.id,
            moduloId,
            temaElegido.id,
            p.enunciado,
            p.codigo ?? null,
            p.explicacion ?? null,
            p.dificultad ?? 'media',
          ]
        );

        await sincronizarOpcionesDePregunta(client, p.id, p.opciones, p.correcta);
        totalPreguntas++;
      }
    }

    // 5. Sincronizar certificaciones, sus temas, preguntas y secuencias
    const resCerts = await sincronizarCertificaciones(client);
    console.log(`✔ ${resCerts.totalTemas} temas y ${resCerts.totalPreguntas} preguntas de certificaciones sincronizadas.`);

    await client.query('COMMIT');
    console.log(`✔ ${totalPreguntas} preguntas de módulos sincronizadas sin borrar el progreso ni reactivar ocultas.`);
    console.log('🎉 ¡Seed global de ExamenDev completado con éxito!');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Error poblando la base de datos:', err);
    process.exitCode = 1;
    throw err;
  } finally {
    client.release();
    if (cerrarPool) await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  seed();
}
