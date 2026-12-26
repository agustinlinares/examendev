import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  crearPartida,
  enviarRespuesta,
  finalizarPartida,
  getFallosPendientes,
  marcarDominada,
  guardarIntentoCompleto,
  getProgresoUsuario,
  reiniciarProgresoUsuario,
  iniciarPartidaTrivia,
  mostrarPreguntaTrivia,
  comprobarRespuestaTrivia,
  guardarPuntuacionTrivia,
} from '../controllers/partidas.controller.js';
import { verificarToken } from '../middlewares/auth.middleware.js';
import { validarBody } from '../middlewares/validate.middleware.js';
import {
  crearPartidaSchema,
  guardarIntentoSchema,
  enviarRespuestaSchema,
  finalizarPartidaSchema,
  iniciarTriviaSchema,
  mostrarTriviaSchema,
  comprobarTriviaRespuestaSchema,
  puntuacionTriviaSchema,
} from '../schemas/partida.schema.js';

const router = Router();

// Límite adicional por IP para endpoints de Trivia (además del límite por usuario en BD)
const triviaLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    mensaje: 'Demasiadas peticiones de trivia seguidas. Espera un minuto antes de volver a intentarlo.',
    error: 'Límite de peticiones de trivia superado.',
  },
});

// POST /trivia/iniciar -> Inicia una sesión de Trivia controlada por el servidor y reparte preguntas sin respuestas
router.post('/trivia/iniciar', verificarToken, triviaLimiter, validarBody(iniciarTriviaSchema), iniciarPartidaTrivia);

// POST /trivia/:sesionId/mostrar -> El navegador avisa de que enseña la pregunta que toca (empieza su reloj)
router.post('/trivia/:sesionId/mostrar', verificarToken, validarBody(mostrarTriviaSchema), mostrarPreguntaTrivia);

// POST /trivia/:sesionId/comprobar -> Responde la pregunta que toca (una vez, en orden); el servidor guarda la respuesta y su tiempo
router.post('/trivia/:sesionId/comprobar', verificarToken, validarBody(comprobarTriviaRespuestaSchema), comprobarRespuestaTrivia);

// POST /puntuaciones -> Valida la sesión de Trivia, corrige en el servidor y guarda la puntuación (un solo envío)
router.post('/puntuaciones', verificarToken, triviaLimiter, validarBody(puntuacionTriviaSchema), guardarPuntuacionTrivia);

// GET /progreso -> Carga el historial de intentos y fallos desde PostgreSQL
router.get('/progreso', verificarToken, getProgresoUsuario);

// POST /progreso/intento -> Guarda un intento de test completo en PostgreSQL
router.post('/progreso/intento', verificarToken, validarBody(guardarIntentoSchema), guardarIntentoCompleto);

// DELETE /progreso -> Reinicia el progreso del usuario en PostgreSQL
router.delete('/progreso', verificarToken, reiniciarProgresoUsuario);

// POST /partidas -> Inicia una nueva partida (practica, simulacro, repaso o trivia)
router.post('/partidas', verificarToken, validarBody(crearPartidaSchema), crearPartida);

// PATCH /partidas/:id/finalizar -> Finaliza la partida y guarda el tiempo
router.patch('/partidas/:id/finalizar', verificarToken, validarBody(finalizarPartidaSchema), finalizarPartida);

// POST /respuestas -> Envía una respuesta; el servidor valida y devuelve puntos (Contrato PDF pág. 3)
router.post('/respuestas', verificarToken, validarBody(enviarRespuestaSchema), enviarRespuesta);

// GET /respuestas/fallos -> Lista de preguntas falladas pendientes para el modo repaso
router.get('/respuestas/fallos', verificarToken, getFallosPendientes);

// PATCH /respuestas/dominar/:preguntaId -> Botón "Ya la domino"
router.patch('/respuestas/dominar/:preguntaId', verificarToken, marcarDominada);

export default router;
