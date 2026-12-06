import { z } from 'zod';

// Filtros para consultar módulos (asignaturas) por ciclo y curso (1º o 2º)
export const filtroModulosSchema = z.object({
  ciclo: z.enum(['dam', 'daw', 'asir', 'smr', 'DAM', 'DAW', 'ASIR', 'SMR']).optional(),
  curso: z.coerce.number().int().min(1).max(2).optional(),
  incluir_inactivos: z.enum(['true', 'false']).optional(),
});

// Filtros para pedir preguntas de un test, simulacro, repaso o trivia
export const pedirPreguntasSchema = z
  .object({
    modulo_id: z.string().trim().min(1).optional(),
    moduloId: z.string().trim().min(1).optional(),
    certificacion_id: z.string().trim().min(1).optional(),
    certificacionId: z.string().trim().min(1).optional(),
    tema_id: z.coerce.number().int().positive().optional(),
    temaId: z.coerce.number().int().positive().optional(),
    tema: z.coerce.number().int().min(0).optional(),
    modo: z.enum(['practica', 'simulacro', 'repaso', 'trivia']).default('practica'),
    cantidad: z.coerce.number().int().min(1).max(100).default(20),
    ids: z.string().trim().min(1).optional(),
  })
  .refine((d) => Boolean(d.modulo_id || d.moduloId || d.certificacion_id || d.certificacionId || d.ids), {
    message: 'Debes indicar modulo_id, certificacion_id o ids',
  })
  .refine((d) => !((d.modulo_id || d.moduloId) && (d.certificacion_id || d.certificacionId)), {
    message: 'No puedes filtrar por módulo y por certificación al mismo tiempo',
  });

export const comprobarPreguntaSchema = z
  .object({
    opcion_id: z.coerce.number().int().positive().nullable().optional(),
    opcionId: z.coerce.number().int().positive().nullable().optional(),
    texto: z.string().trim().min(1).nullable().optional(),
  })
  .refine((d) => (d.opcion_id ?? d.opcionId) != null || Boolean(d.texto), {
    message: 'Debes enviar opcion_id o texto de la opción elegida',
  });
