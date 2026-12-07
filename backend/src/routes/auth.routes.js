import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  register,
  login,
  yo,
  solicitarRecuperacion,
  restablecerPassword,
} from '../controllers/auth.controller.js';
import { verificarToken } from '../middlewares/auth.middleware.js';
import { validarBody } from '../middlewares/validate.middleware.js';
import {
  registerSchema,
  loginSchema,
  recuperarSchema,
  restablecerSchema,
} from '../schemas/auth.schema.js';

const router = Router();

// Límite de intentos contra fuerza bruta en login, registro y recuperación (15 req / 15 min por IP)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    mensaje: 'Demasiados intentos. Espera unos minutos antes de volver a intentarlo.',
    error: 'Demasiados intentos en autenticación.',
  },
});

// POST /auth/registro y POST /auth/register
router.post('/registro', authLimiter, validarBody(registerSchema), register);
router.post('/register', authLimiter, validarBody(registerSchema), register);

// POST /auth/login
router.post('/login', authLimiter, validarBody(loginSchema), login);

// GET /auth/yo y GET /auth/me
router.get('/yo', verificarToken, yo);
router.get('/me', verificarToken, yo);

// POST /auth/recuperar y POST /auth/restablecer
router.post('/recuperar', authLimiter, validarBody(recuperarSchema), solicitarRecuperacion);
router.post('/restablecer', authLimiter, validarBody(restablecerSchema), restablecerPassword);

export default router;
