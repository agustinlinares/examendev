import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CICLOS, MODULOS, PREGUNTAS, SECCIONES, TODAS_LAS_PREGUNTAS } from '../../../frontend/src/data/index.js';
import { CERTIFICACIONES_CONTENIDO, CERTIFICACIONES_INICIALES } from './certificacionesData.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../../../');

export const ARCHIVOS_TEMARIOS = {
  cliente: 'temarios/2nd_DAW/desarrollo-web-entorno-cliente.md',
  servidor: 'temarios/2nd_DAW/desarrollo-web-entorno-servidor.md',
  despliegue: 'temarios/2nd_DAW/despliegue_de_aplicaciones_web.md',
  'interfaces-web': 'temarios/2nd_DAW/diseno-interfaces-web.md',
  sostenibilidad: 'temarios/sostenibilidad-sistema-productivo.md',
  digitalizacion: 'temarios/digitalizacion-sectores-productivos.md',
  ingles: 'temarios/ingles-profesional.md',
  'mpo-arquitectura-nube': 'temarios/mpo-ii-arquitectura-nube.md',
};

export async function cargarTemariosMarkdown() {
  const resultado = {};
  for (const [moduloId, relPath] of Object.entries(ARCHIVOS_TEMARIOS)) {
    try {
      const fullPath = path.join(ROOT_DIR, relPath);
      resultado[moduloId] = await fs.readFile(fullPath, 'utf-8');
    } catch {
      resultado[moduloId] = null;
    }
  }
  return resultado;
}

const esc = (str) => {
  if (str === null || str === undefined) return 'NULL';
  return `'${String(str).replace(/'/g, "''")}'`;
};

async function generateSql() {
  const temariosMd = await cargarTemariosMarkdown();
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schemaSql = await fs.readFile(schemaPath, 'utf-8');

  const totalTemasModulos = MODULOS.reduce((acc, m) => acc + m.temas.length, 0);
  const totalTemasCerts = CERTIFICACIONES_CONTENIDO.reduce((acc, c) => acc + c.temas.length, 0);
  const totalPreguntasCerts = CERTIFICACIONES_CONTENIDO.reduce((acc, c) => acc + c.preguntas.length, 0);
  const totalPreguntas = TODAS_LAS_PREGUNTAS.length + totalPreguntasCerts;
  const totalOpciones =
    TODAS_LAS_PREGUNTAS.reduce((acc, p) => acc + p.opciones.length, 0) +
    CERTIFICACIONES_CONTENIDO.reduce((acc, c) => acc + c.preguntas.reduce((s, p) => s + p.opciones.length, 0), 0);

  const lines = [];
  lines.push('-- =====================================================================');
  lines.push('-- SEED GLOBAL AUTOCONTENIDO E INCREMENTAL (UPSERT) PARA POSTGRESQL');
  lines.push('-- Actualiza Ciclos, Módulos, Certificaciones, Temas, Preguntas y Opciones');
  lines.push('-- SIN BORRAR usuarios/progreso ni reactivar preguntas ocultadas en /panel.');
  lines.push(`-- Incluye: ${CICLOS.length} Ciclos, ${MODULOS.length} Módulos, ${CERTIFICACIONES_INICIALES.length} Certificaciones,`);
  lines.push(`--          ${totalTemasModulos + totalTemasCerts} Temas, ${totalPreguntas} Preguntas y ${totalOpciones} Opciones`);
  lines.push('-- =====================================================================');
  lines.push('BEGIN;');
  lines.push('');
  lines.push('-- 0. ESQUEMA DE TABLAS (DDL)');
  lines.push(schemaSql);
  lines.push('');

  // 1. Ciclos (UPSERT)
  lines.push(`-- 1. CICLOS (${CICLOS.length})`);
  lines.push('INSERT INTO ciclos (id, sigla, nombre, grado, activo) VALUES');
  lines.push(
    CICLOS.map((c) => `(${esc(c.id)}, ${esc(c.sigla)}, ${esc(c.nombre)}, ${esc(c.grado)}, TRUE)`).join(',\n')
  );
  lines.push('ON CONFLICT (id) DO UPDATE SET');
  lines.push('  sigla = EXCLUDED.sigla,');
  lines.push('  nombre = EXCLUDED.nombre,');
  lines.push('  grado = EXCLUDED.grado;');
  lines.push('');

  // 2. Módulos (UPSERT con hoja_ruta_md sin pisar activo)
  lines.push(`-- 2. MÓDULOS (${MODULOS.length}) CON HOJAS DE RUTA`);
  lines.push('INSERT INTO modulos (id, nombre, descripcion, hoja_ruta_md, activo) VALUES');
  lines.push(
    MODULOS.map((m) => {
      const md = temariosMd[m.id] ?? null;
      return `(${esc(m.id)}, ${esc(m.nombre)}, ${esc(m.descripcion)}, ${esc(md)}, TRUE)`;
    }).join(',\n')
  );
  lines.push('ON CONFLICT (id) DO UPDATE SET');
  lines.push('  nombre = EXCLUDED.nombre,');
  lines.push('  descripcion = EXCLUDED.descripcion,');
  lines.push('  hoja_ruta_md = EXCLUDED.hoja_ruta_md;');
  lines.push('');

  // 3. Ciclo_Modulo (UPSERT)
  lines.push('-- 3. RELACIÓN CICLO_MODULO (1º y 2º CURSO)');
  lines.push('INSERT INTO ciclo_modulo (ciclo_id, modulo_id, curso) VALUES');
  const cmRows = [];
  for (const m of MODULOS) {
    for (const sigla of m.ciclos) {
      cmRows.push(`(${esc(sigla.toLowerCase())}, ${esc(m.id)}, ${m.curso})`);
    }
  }
  lines.push(cmRows.join(',\n'));
  lines.push('ON CONFLICT (ciclo_id, modulo_id) DO UPDATE SET curso = EXCLUDED.curso;');
  lines.push('');

  // 4. Certificaciones (UPSERT sin pisar activo)
  lines.push(`-- 4. CERTIFICACIONES (${CERTIFICACIONES_INICIALES.length})`);
  lines.push('INSERT INTO certificaciones (id, codigo_examen, nombre, proveedor, nivel, tiempo_minutos, nota_aprobado, descripcion, activo) VALUES');
  lines.push(
    CERTIFICACIONES_INICIALES.map(
      (c) =>
        `(${esc(c.id)}, ${esc(c.codigo_examen)}, ${esc(c.nombre)}, ${esc(c.proveedor)}, ${esc(c.nivel)}, ${c.tiempo_minutos}, ${c.nota_aprobado}, ${esc(c.descripcion)}, ${c.activo ? 'TRUE' : 'FALSE'})`
    ).join(',\n')
  );
  lines.push('ON CONFLICT (id) DO UPDATE SET');
  lines.push('  codigo_examen = EXCLUDED.codigo_examen,');
  lines.push('  nombre = EXCLUDED.nombre,');
  lines.push('  proveedor = EXCLUDED.proveedor,');
  lines.push('  nivel = EXCLUDED.nivel,');
  lines.push('  tiempo_minutos = EXCLUDED.tiempo_minutos,');
  lines.push('  nota_aprobado = EXCLUDED.nota_aprobado,');
  lines.push('  descripcion = EXCLUDED.descripcion;');
  lines.push('');

  // 5. Temas (UPSERT por clave natural sin IDs hardcodeados)
  lines.push(`-- 5. TEMAS DE MÓDULOS (${totalTemasModulos}) Y CERTIFICACIONES (${totalTemasCerts})`);
  const temaModuloRows = [];
  for (const m of MODULOS) {
    for (let i = 0; i < m.temas.length; i++) {
      temaModuloRows.push(`(${esc(m.id)}, NULL, ${i + 1}, ${esc(m.temas[i])})`);
    }
  }
  lines.push('INSERT INTO temas (modulo_id, certificacion_id, orden, nombre) VALUES');
  lines.push(temaModuloRows.join(',\n'));
  lines.push('ON CONFLICT (modulo_id, orden) WHERE modulo_id IS NOT NULL DO UPDATE SET nombre = EXCLUDED.nombre;');
  lines.push('');

  const temaCertRows = [];
  for (const c of CERTIFICACIONES_CONTENIDO) {
    for (let i = 0; i < c.temas.length; i++) {
      temaCertRows.push(`(NULL, ${esc(c.certificacionId)}, ${i + 1}, ${esc(c.temas[i])})`);
    }
  }
  lines.push('INSERT INTO temas (modulo_id, certificacion_id, orden, nombre) VALUES');
  lines.push(temaCertRows.join(',\n'));
  lines.push('ON CONFLICT (certificacion_id, orden) WHERE certificacion_id IS NOT NULL DO UPDATE SET nombre = EXCLUDED.nombre;');
  lines.push(`SELECT setval('temas_id_seq', COALESCE((SELECT MAX(id) FROM temas), 1), true);`);
  lines.push('');

  // 6. Preguntas (módulos + certificaciones, sin pisar 'activa')
  lines.push(`-- 6. PREGUNTAS (${totalPreguntas})`);
  lines.push('INSERT INTO preguntas (id, modulo_id, certificacion_id, tema_id, enunciado, codigo, explicacion, dificultad, activa) VALUES');
  const pregRows = [];
  const opcTempRows = [];

  for (const [moduloId, listaPreguntas] of Object.entries(PREGUNTAS)) {
    const modulo = MODULOS.find((m) => m.id === moduloId);
    const temas = modulo?.temas ?? [];
    for (let i = 0; i < listaPreguntas.length; i++) {
      const p = listaPreguntas[i];
      let ordenTema = (i % temas.length) + 1;
      if (typeof p.tema === 'number' && temas[p.tema]) {
        ordenTema = p.tema + 1;
      } else if (typeof p.tema === 'string') {
        const idx = temas.findIndex((t) => t.toLowerCase() === p.tema.toLowerCase());
        if (idx >= 0) ordenTema = idx + 1;
      }

      const temaSubquery = `(SELECT id FROM temas WHERE modulo_id = ${esc(moduloId)} AND orden = ${ordenTema} LIMIT 1)`;
      pregRows.push(
        `(${esc(p.id)}, ${esc(moduloId)}, NULL, ${temaSubquery}, ${esc(p.enunciado)}, ${esc(p.codigo ?? null)}, ${esc(p.explicacion ?? null)}, ${esc(p.dificultad ?? 'media')}, TRUE)`
      );

      for (let idxOp = 0; idxOp < p.opciones.length; idxOp++) {
        const esCorrecta = idxOp === p.correcta ? 'TRUE' : 'FALSE';
        opcTempRows.push(`(${esc(p.id)}, ${idxOp + 1}, ${esc(p.opciones[idxOp])}, ${esCorrecta})`);
      }
    }
  }

  for (const c of CERTIFICACIONES_CONTENIDO) {
    for (const p of c.preguntas) {
      const ordenTema = p.temaOrden ?? 1;
      const temaSubquery = `(SELECT id FROM temas WHERE certificacion_id = ${esc(c.certificacionId)} AND orden = ${ordenTema} LIMIT 1)`;
      pregRows.push(
        `(${esc(p.id)}, NULL, ${esc(c.certificacionId)}, ${temaSubquery}, ${esc(p.enunciado)}, ${esc(p.codigo ?? null)}, ${esc(p.explicacion ?? null)}, ${esc(p.dificultad ?? 'media')}, TRUE)`
      );

      for (let idxOp = 0; idxOp < p.opciones.length; idxOp++) {
        const esCorrecta = idxOp === p.correcta ? 'TRUE' : 'FALSE';
        opcTempRows.push(`(${esc(p.id)}, ${idxOp + 1}, ${esc(p.opciones[idxOp])}, ${esCorrecta})`);
      }
    }
  }

  lines.push(pregRows.join(',\n'));
  lines.push('ON CONFLICT (id) DO UPDATE SET');
  lines.push('  modulo_id = EXCLUDED.modulo_id,');
  lines.push('  certificacion_id = EXCLUDED.certificacion_id,');
  lines.push('  tema_id = EXCLUDED.tema_id,');
  lines.push('  enunciado = EXCLUDED.enunciado,');
  lines.push('  codigo = EXCLUDED.codigo,');
  lines.push('  explicacion = EXCLUDED.explicacion,');
  lines.push('  dificultad = EXCLUDED.dificultad;');
  lines.push('');

  // 7. Opciones sincronizadas por posición (preserva opciones.id y respuestas.opcion_id)
  lines.push(`-- 7. OPCIONES (${totalOpciones})`);
  lines.push('CREATE TEMP TABLE _seed_opciones (');
  lines.push('  pregunta_id VARCHAR(60) NOT NULL,');
  lines.push('  orden INT NOT NULL,');
  lines.push('  texto TEXT NOT NULL,');
  lines.push('  es_correcta BOOLEAN NOT NULL');
  lines.push(') ON COMMIT DROP;');
  lines.push('');
  lines.push('INSERT INTO _seed_opciones (pregunta_id, orden, texto, es_correcta) VALUES');
  lines.push(opcTempRows.join(',\n'));
  lines.push(';');
  lines.push('');
  lines.push('WITH actuales AS (');
  lines.push('  SELECT id, pregunta_id, ROW_NUMBER() OVER (PARTITION BY pregunta_id ORDER BY id ASC) AS orden');
  lines.push('  FROM opciones');
  lines.push('  WHERE pregunta_id IN (SELECT DISTINCT pregunta_id FROM _seed_opciones)');
  lines.push(')');
  lines.push('UPDATE opciones o');
  lines.push('SET texto = s.texto, es_correcta = s.es_correcta');
  lines.push('FROM actuales a');
  lines.push('JOIN _seed_opciones s ON s.pregunta_id = a.pregunta_id AND s.orden = a.orden');
  lines.push('WHERE o.id = a.id;');
  lines.push('');
  lines.push('INSERT INTO opciones (pregunta_id, texto, es_correcta)');
  lines.push('SELECT s.pregunta_id, s.texto, s.es_correcta');
  lines.push('FROM _seed_opciones s');
  lines.push('WHERE NOT EXISTS (');
  lines.push('  SELECT 1');
  lines.push('  FROM (');
  lines.push('    SELECT pregunta_id, ROW_NUMBER() OVER (PARTITION BY pregunta_id ORDER BY id ASC) AS orden');
  lines.push('    FROM opciones');
  lines.push('    WHERE pregunta_id = s.pregunta_id');
  lines.push('  ) a');
  lines.push('  WHERE a.orden = s.orden');
  lines.push(')');
  lines.push('ORDER BY s.pregunta_id, s.orden;');
  lines.push('');
  lines.push('WITH sobrantes AS (');
  lines.push('  SELECT o.id');
  lines.push('  FROM (');
  lines.push('    SELECT id, pregunta_id, ROW_NUMBER() OVER (PARTITION BY pregunta_id ORDER BY id ASC) AS orden');
  lines.push('    FROM opciones');
  lines.push('    WHERE pregunta_id IN (SELECT DISTINCT pregunta_id FROM _seed_opciones)');
  lines.push('  ) o');
  lines.push('  LEFT JOIN _seed_opciones s ON s.pregunta_id = o.pregunta_id AND s.orden = o.orden');
  lines.push('  WHERE s.orden IS NULL');
  lines.push(')');
  lines.push('DELETE FROM opciones WHERE id IN (SELECT id FROM sobrantes);');
  lines.push('');
  lines.push(`SELECT setval('opciones_id_seq', COALESCE((SELECT MAX(id) FROM opciones), 1), true);`);
  lines.push('');
  lines.push('COMMIT;');

  const outPath = path.join(__dirname, 'seed_data.sql');
  await fs.writeFile(outPath, lines.join('\n'), 'utf-8');

  const globalJsonPath = path.join(__dirname, 'seed_global.json');
  const globalPayload = {
    generadoEn: new Date().toISOString(),
    resumen: {
      ciclos: CICLOS.length,
      secciones: SECCIONES.length,
      modulos: MODULOS.length,
      certificaciones: CERTIFICACIONES_INICIALES.length,
      hojasDeRuta: Object.values(temariosMd).filter(Boolean).length,
      temas: totalTemasModulos + totalTemasCerts,
      preguntas: totalPreguntas,
      opciones: totalOpciones,
    },
    ciclos: CICLOS,
    secciones: SECCIONES,
    modulos: MODULOS.map((m) => ({
      ...m,
      hojaRutaArchivo: ARCHIVOS_TEMARIOS[m.id] ?? null,
      hojaRutaMarkdown: temariosMd[m.id] ?? null,
      totalPreguntas: PREGUNTAS[m.id]?.length ?? 0,
    })),
    preguntasPorModulo: PREGUNTAS,
    certificaciones: CERTIFICACIONES_INICIALES,
    certificacionesContenido: CERTIFICACIONES_CONTENIDO,
  };
  await fs.writeFile(globalJsonPath, JSON.stringify(globalPayload, null, 2), 'utf-8');

  console.log(`✔ Archivo SQL global (UPSERT sin pérdida de progreso) generado: ${outPath}`);
  console.log(`✔ Archivo JSON global generado: ${globalJsonPath}`);
  console.log(
    `  (${CICLOS.length} ciclos, ${MODULOS.length} módulos, ${CERTIFICACIONES_INICIALES.length} certificaciones, ${totalTemasModulos + totalTemasCerts} temas, ${totalPreguntas} preguntas y ${totalOpciones} opciones)`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  generateSql();
}
