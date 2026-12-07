import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';

import authRoutes from './routes/auth.routes.js';
import perfilRoutes from './routes/perfil.routes.js';
import catalogoRoutes from './routes/catalogo.routes.js';
import partidasRoutes from './routes/partidas.routes.js';
import statsRoutes from './routes/stats.routes.js';
import rankingRoutes from './routes/ranking.routes.js';
import studioRoutes from './routes/studio.routes.js';
import adminRoutes from './routes/admin.routes.js';
import { asegurarBaseDeDatosLista } from './db/init.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// Confianza en el primer proxy inverso (Render, Railway, Nginx...) para rate limiting por IP real
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet());

// CORS restringido a los orígenes configurados (CORS_ORIGIN o FRONTEND_URL)
const origenesConfig = (process.env.CORS_ORIGIN || process.env.FRONTEND_URL || '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const origenesPermitidos = new Set(
  origenesConfig.length > 0
    ? origenesConfig
    : process.env.NODE_ENV === 'production'
      ? []
      : ['http://localhost:5173', 'http://127.0.0.1:5173']
);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || origenesPermitidos.has(origin.replace(/\/+$/, ''))) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);
app.use(express.json({ limit: '1mb' }));

// Endpoint de salud del servidor
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', servicio: 'ExamenDev API' });
});

// Rutas del Contrato entre Backend y Frontend (según PDF Página 3)
// Se exponen tanto en la raíz (/ranking, /stats/temas, /respuestas, /perfil) como bajo /api/...
const apiRouter = express.Router();
apiRouter.use('/auth', authRoutes);
apiRouter.use('/', perfilRoutes);
apiRouter.use('/stats', statsRoutes);
apiRouter.use('/ranking', rankingRoutes);
apiRouter.use('/studio', studioRoutes);
apiRouter.use('/admin', adminRoutes);
apiRouter.use('/', catalogoRoutes);
apiRouter.use('/', partidasRoutes);

app.use('/', apiRouter);
app.use('/api', apiRouter);

app.listen(PORT, async () => {
  console.log(`🚀 Servidor Backend de ExamenDev escuchando en http://localhost:${PORT}`);
  await asegurarBaseDeDatosLista();
});
