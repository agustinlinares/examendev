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

// Schema para cada respuesta individual enviada en una partida de Trivia
const respuestaTriviaItemSchema = z.object({
  pregunta_id: z.string().min(1, 'pregunta_id es obligatorio'),
  opcion_id: z.coerce.number().int().positive().nullable().optional(),
  opcion_texto: z.string().nullable().optional(),
  opcion_indice: z.coerce.number().int().min(0).max(10).nullable().optional(),
  tiempo_segundos: z.coerce.number().min(0).max(20).optional(),
});

// Schema para POST /puntuaciones: el cliente solo envía las respuestas elegidas y el tiempo;
// el servidor corrige contra PostgreSQL y calcula puntos, aciertos y racha.
export const puntuacionTriviaSchema = z
  .object({
    moduloId: z.string().min(1, 'El módulo es obligatorio'),
    respuestas: z
      .array(respuestaTriviaItemSchema)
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
