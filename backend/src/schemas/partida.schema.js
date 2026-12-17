import { z } from 'zod';

// Schema para iniciar una partida nueva (tabla: partidas)
export const crearPartidaSchema = z
  .object({
    modulo_id: z.string().min(1).optional().nullable(),
    certificacion_id: z.string().min(1).optional().nullable(),
    modo: z.enum(['practica', 'simulacro', 'repaso', 'trivia']),
  })
  .refine((data) => Boolean(data.modulo_id || data.certificacion_id), {
    message: 'Debes especificar un modulo_id o un certificacion_id para iniciar la partida',
  });

// Schema para POST /respuestas (tabla: respuestas)
export const enviarRespuestaSchema = z.object({
  partida_id: z.coerce.number().int().positive({ message: 'partida_id es obligatorio' }),
  pregunta_id: z.string().min(1, 'pregunta_id es obligatorio'),
  opcion_id: z.coerce.number().int().positive().nullable().optional(),
});

// Schema para finalizar una partida (tabla: partidas)
export const finalizarPartidaSchema = z.object({
  tiempo_segundos: z.coerce.number().int().min(0).default(0),
});

// Schema para iniciar una sesión de Trivia controlada por el servidor (POST /trivia/iniciar)
export const iniciarTriviaSchema = z.object({
  moduloId: z.string({ error: 'El módulo es obligatorio' }).trim().min(1, 'El módulo es obligatorio'),
  tema: z.coerce.number().int().min(0).max(100).nullable().optional(),
  cantidad: z.coerce.number().int().min(1).max(30).default(20),
});

// Schema para comprobar una respuesta individual durante una sesión de Trivia (POST /trivia/:sesionId/comprobar)
export const comprobarTriviaRespuestaSchema = z.object({
  pregunta_id: z.string({ error: 'pregunta_id es obligatorio' }).trim().min(1, 'pregunta_id es obligatorio'),
  opcion_id: z.coerce.number().int().positive().nullable().optional(),
  opcion_texto: z.string().nullable().optional(),
});

// Schema para cada respuesta individual enviada en una partida de Trivia
const respuestaTriviaItemSchema = z.object({
  pregunta_id: z.string({ error: 'pregunta_id es obligatorio' }).min(1, 'pregunta_id es obligatorio'),
  opcion_id: z.coerce.number().int().positive().nullable().optional(),
  opcion_texto: z.string().nullable().optional(),
  opcion_indice: z.coerce.number().int().min(0).max(10).nullable().optional(),
  tiempo_segundos: z.coerce.number().min(0).max(20).optional(),
});

// Schema para POST /puntuaciones: el cliente envía el sesionId repartido por /trivia/iniciar
// y las respuestas elegidas; el servidor valida la sesión, los tiempos y calcula puntos y racha.
export const puntuacionTriviaSchema = z
  .object({
    sesionId: z.string({ error: 'sesionId es obligatorio' }).trim().min(1, 'sesionId es obligatorio'),
    moduloId: z.string({ error: 'El módulo es obligatorio' }).trim().min(1, 'El módulo es obligatorio'),
    respuestas: z
      .array(respuestaTriviaItemSchema, { error: 'Debes enviar las respuestas de la partida' })
      .min(1, 'Debes enviar al menos una respuesta')
      .max(30, 'Una partida de trivia no puede tener más de 30 preguntas'),
  })
  .refine(
    (d) => {
      const ids = d.respuestas.map((r) => r.pregunta_id);
      return new Set(ids).size === ids.length;
    },
    { message: 'No se pueden enviar preguntas duplicadas en la misma partida' }
  );
