import { Router } from 'express';
import {
  getCiclos,
  getModulos,
  getCertificaciones,
  getTemas,
  getPreguntas,
  comprobarPregunta,
  getCatalogoCompleto,
} from '../controllers/catalogo.controller.js';
import { tokenOpcional, verificarToken } from '../middlewares/auth.middleware.js';
import { validarBody, validarQuery } from '../middlewares/validate.middleware.js';
import {
  filtroModulosSchema,
  pedirPreguntasSchema,
  comprobarPreguntaSchema,
} from '../schemas/catalogo.schema.js';

const router = Router();

// GET /ciclos -> Grados de FP (DAM, DAW, ASIR, SMR)
router.get('/ciclos', getCiclos);

// GET /modulos -> Asignaturas de FP (filtrable por ?ciclo=dam&curso=1)
router.get('/modulos', validarQuery(filtroModulosSchema), getModulos);

// GET /certificaciones -> Certificaciones (Microsoft AZ-900, SC-900, etc.) con temas y conteo
router.get('/certificaciones', getCertificaciones);

// GET /temas -> Temas de un módulo o certificación
router.get('/temas', getTemas);

// GET /preguntas -> Preguntas activas barajadas (en trivia sin respuesta correcta ni explicación)
router.get('/preguntas', tokenOpcional, validarQuery(pedirPreguntasSchema), getPreguntas);

// POST /preguntas/:id/comprobar -> Comprueba una respuesta individual en el servidor (requiere sesión)
router.post('/preguntas/:id/comprobar', verificarToken, validarBody(comprobarPreguntaSchema), comprobarPregunta);

// GET /catalogo-completo -> Metadatos de ciclos y módulos (sin preguntas ni respuestas)
router.get('/catalogo-completo', getCatalogoCompleto);

export default router;
