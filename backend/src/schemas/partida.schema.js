import { z } from 'zod';

// Schema para iniciar una partida nueva (tabla: partidas)
export const crearPartidaSchema = z
  .object({
    modulo_id: z.string().min(1).optional().nullable(),
    certificacion_id: z.string().min(1).optional().nullable(),
    // La trivia solo se juega por /trivia/iniciar y /puntuaciones (el servidor corrige y mide el tiempo).
    modo: z.enum(['practica', 'simulacro', 'repaso']),
  })
  .refine((data) => Boolean(data.modulo_id || data.certificacion_id), {
    message: 'Debes especificar un modulo_id o un certificacion_id para iniciar la partida',
  });

// Schema para POST /progreso/intento (test de estudio completo; la trivia va por /puntuaciones)
// Hasta 200 preguntas: el repaso puede incluir todos los fallos de un módulo (el mayor tiene ~100).
const MAX_PREGUNTAS_INTENTO = 200;
export const guardarIntentoSchema = z
  .object({
    moduloId: z.string().trim().min(1, 'moduloId es obligatorio'),
    modo: z.enum(['practica', 'simulacro', 'repaso']),
    preguntas: z
      .array(
        z
          .object({
            id: z.string().min(1),
            opciones: z.array(z.string()).max(10),
            correcta: z.number().int().min(0).nullable().optional(),
          })
          .passthrough()
      )
      .min(1)
      .max(MAX_PREGUNTAS_INTENTO),
    respuestas: z.array(z.number().int().min(0).nullable()).max(MAX_PREGUNTAS_INTENTO),
    segundos: z.coerce.number().min(0).max(86400).transform(Math.round).optional(),
  })
  .refine((data) => data.respuestas.length === data.preguntas.length, {
    message: 'Debe haber una respuesta (o null) por cada pregunta',
    path: ['respuestas'],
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

// Schema para POST /trivia/:sesionId/mostrar (el navegador avisa de qué pregunta enseña)
export const mostrarTriviaSchema = z.object({
  pregunta_id: z.string({ error: 'pregunta_id es obligatorio' }).trim().min(1, 'pregunta_id es obligatorio'),
});

// Schema para cada respuesta individual enviada en una partida de Trivia
const respuestaTriviaItemSchema = z.object({
  pregunta_id: z.string({ error: 'pregunta_id es obligatorio' }).min(1, 'pregunta_id es obligatorio'),
  opcion_id: z.coerce.number().int().positive().nullable().optional(),
  opcion_texto: z.string().nullable().optional(),
  opcion_indice: z.coerce.number().int().min(0).max(10).nullable().optional(),
  tiempo_segundos: z.coerce.number().min(0).max(20).optional(),
});

// Schema para POST /puntuaciones: cierra la partida indicada por sesionId. El servidor la puntúa
// con las respuestas que guardó en /trivia/:sesionId/comprobar; "respuestas" se acepta por
// compatibilidad con clientes antiguos, pero se ignora.
export const puntuacionTriviaSchema = z.object({
  sesionId: z.string({ error: 'sesionId es obligatorio' }).trim().min(1, 'sesionId es obligatorio'),
  moduloId: z.string({ error: 'El módulo es obligatorio' }).trim().min(1, 'El módulo es obligatorio'),
  respuestas: z.array(respuestaTriviaItemSchema).max(30).optional(),
});
