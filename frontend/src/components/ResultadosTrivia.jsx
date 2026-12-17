import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import TextoCodigo from './TextoCodigo.jsx';
import { Spinner } from './estados/Estados.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { puntuacionesApi } from '../api/puntuaciones.js';
import { TRIVIA, formatearPuntos } from '../utils/puntos.js';
import { guardarPartidaPendiente } from '../utils/partidaPendiente.js';

const LETRAS = ['A', 'B', 'C', 'D'];

function mensaje(aciertos, total) {
  const pct = total ? aciertos / total : 0;
  if (pct >= 0.9) return '¡Partida de leyenda!';
  if (pct >= 0.7) return '¡Gran partida!';
  if (pct >= 0.5) return 'Buena partida';
  return 'Sigue entrenando';
}

export default function ResultadosTrivia({ modulo, resumen, onRepetir }) {
  const { usuario } = useAuth();
  const { detalle, puntos, aciertos, total, rachaMax, segundos } = resumen;
  const [envio, setEnvio] = useState({ estado: 'inicial' });
  const enviadoRef = useRef(false);

  // El servidor valida la sesión, corrige y calcula los puntos: solo se envía sesionId, qué opción se eligió y cuánto se tardó.
  const datosPartida = {
    ...(resumen.sesionId ? { sesionId: resumen.sesionId } : {}),
    moduloId: modulo.id,
    respuestas: detalle.map((d) => ({
      pregunta_id: d.pregunta.id,
      opcion_texto: d.elegida !== null && d.elegida !== undefined ? d.pregunta.opciones[d.elegida] : null,
      tiempo_segundos: Math.min(TRIVIA.segundosPorPregunta, Math.max(0, d.segundos ?? TRIVIA.segundosPorPregunta)),
    })),
  };
  // Resumen calculado en el navegador: solo lo usa el modo demostración (sin backend).
  const resumenLocal = { puntos, aciertos, total, rachaMax, segundos };

  const enviar = () => {
    setEnvio({ estado: 'enviando' });
    puntuacionesApi
      .enviarPartida(datosPartida, resumenLocal)
      .then((r) =>
        setEnvio({
          estado: 'ok',
          posicion: r.posicionGlobal,
          partida: r.partida,
          detalle: Array.isArray(r.detalle) ? r.detalle : null,
          nuevaMejor: r.nuevaMejorMarca,
          mejorAnterior: r.mejorMarcaAnterior,
        }),
      )
      .catch((error) => setEnvio({ estado: 'error', error }));
  };

  // Con sesión iniciada, la partida se guarda en el ranking automáticamente (una vez).
  // Sin sesión, se guarda como pendiente para enviarla tras iniciar sesión.
  useEffect(() => {
    if (enviadoRef.current) return;
    enviadoRef.current = true;
    if (usuario) enviar();
    else guardarPartidaPendiente(datosPartida, resumenLocal);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Si el servidor ha guardado la partida, manda su cálculo (es el que cuenta para el ranking).
  const puntosConfirmados = envio.estado === 'ok' && Number.isFinite(envio.partida?.puntos) ? envio.partida.puntos : null;
  // El desglose usa también el cálculo del servidor (mide el tiempo con su reloj), para que cuadre con el total.
  const filas = envio.detalle
    ? detalle.map((d) => {
        const s = envio.detalle.find((x) => String(x.pregunta_id) === String(d.pregunta.id));
        if (!s) return d;
        return {
          ...d,
          acierto: Boolean(s.es_correcta),
          segundos: d.elegida === null ? d.segundos : Number(s.tiempo_segundos),
          base: s.base,
          rapidez: s.rapidez,
          multiplicador: s.multiplicador,
          total: s.total,
        };
      })
    : detalle;
  const puntosFinales = puntosConfirmados ?? puntos;
  const sumaBase = filas.reduce((s, d) => s + d.base, 0);
  const sumaRapidez = filas.reduce((s, d) => s + d.rapidez, 0);
  const extraRacha = filas.reduce((s, d) => s + d.total, 0) - sumaBase - sumaRapidez;
  const respondidas = filas.filter((d) => d.elegida !== null);
  const tiempoMedio = respondidas.length ? respondidas.reduce((s, d) => s + d.segundos, 0) / respondidas.length : 0;

  return (
    <section className="resultados-trivia contenedor contenedor--medio">
      <div className="resultados-trivia__cabecera seccion-oscura">
        <span className="pildora">Trivia · {modulo.nombre}</span>
        <h1 className="titulo-display titulo-display--md">{mensaje(aciertos, total)}</h1>
        <p className="resultados-trivia__total">
          <span>{formatearPuntos(puntosFinales)}</span> puntos
        </p>
        <dl className="resultados-trivia__datos">
          <div>
            <dt>Aciertos</dt>
            <dd>
              {aciertos}/{total}
            </dd>
          </div>
          <div>
            <dt>Mejor racha</dt>
            <dd>🔥 {rachaMax}</dd>
          </div>
          <div>
            <dt>Tiempo medio</dt>
            <dd>{tiempoMedio.toLocaleString('es-ES', { maximumFractionDigits: 1 })} s</dd>
          </div>
        </dl>
      </div>

      {/* Estado del envío al ranking */}
      <div className="resultados-trivia__ranking">
        {usuario ? (
          envio.estado === 'enviando' || envio.estado === 'inicial' ? (
            <p className="alerta alerta--info" role="status">
              <Spinner pequeno etiqueta="Guardando" /> Guardando tu puntuación en el ranking…
            </p>
          ) : envio.estado === 'ok' ? (
            <p className="alerta alerta--ok" role="status">
              Puntuación guardada.{' '}
              {envio.nuevaMejor === false
                ? `Tu mejor partida en ${modulo.nombre} sigue siendo de ${formatearPuntos(envio.mejorAnterior)} puntos: en el ranking cuenta la mejor de cada módulo.`
                : envio.nuevaMejor && envio.mejorAnterior > 0
                  ? `¡Nueva mejor marca en ${modulo.nombre}! (antes, ${formatearPuntos(envio.mejorAnterior)}).`
                  : ''}
              {envio.posicion ? ` Vas en la posición ${envio.posicion} del ranking global.` : ''}{' '}
              <Link to="/ranking" className="enlace">
                Ver ranking
              </Link>
            </p>
          ) : (
            <div className="alerta alerta--error" role="alert">
              No se ha podido guardar la puntuación: {envio.error?.message}{' '}
              <button type="button" className="btn btn--oscuro btn--sm" onClick={enviar}>
                Reintentar
              </button>
            </div>
          )
        ) : (
          <div className="alerta alerta--info">
            <strong>¿Quieres entrar en el ranking?</strong> Inicia sesión o crea una cuenta y guardaremos esta partida.
            <span className="alerta__acciones">
              <Link to={`/login?volver=${encodeURIComponent('/ranking')}`} className="btn btn--primario btn--sm">
                Iniciar sesión
              </Link>
              <Link to={`/registro?volver=${encodeURIComponent('/ranking')}`} className="btn btn--oscuro btn--sm">
                Crear cuenta
              </Link>
            </span>
          </div>
        )}
      </div>

      <h2 className="subtitulo-seccion">Desglose de puntos</h2>
      <dl className="desglose">
        <div>
          <dt>Puntos base</dt>
          <dd>{formatearPuntos(sumaBase)}</dd>
          <span>100 por acierto</span>
        </div>
        <div>
          <dt>Bonus de rapidez</dt>
          <dd>+{formatearPuntos(sumaRapidez)}</dd>
          <span>hasta 50 por respuesta rápida</span>
        </div>
        <div>
          <dt>Extra por racha</dt>
          <dd>+{formatearPuntos(extraRacha)}</dd>
          <span>×1,5 desde 3 seguidas · ×2 desde 5</span>
        </div>
        <div className="desglose__total">
          <dt>Total</dt>
          <dd>{formatearPuntos(puntosFinales)}</dd>
        </div>
      </dl>

      <div className="tabla-scroll">
        <table className="tabla tabla--desglose">
          <caption className="sr-only">Puntos de cada pregunta</caption>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Pregunta</th>
              <th scope="col">Tiempo</th>
              <th scope="col">Base</th>
              <th scope="col">Rapidez</th>
              <th scope="col">Racha</th>
              <th scope="col">Puntos</th>
            </tr>
          </thead>
          <tbody>
            {filas.map((d, i) => (
              <tr key={d.pregunta.id} className={d.acierto ? '' : 'fila--fallo'}>
                <td>
                  <span className={`marca ${d.acierto ? 'marca--ok' : 'marca--ko'}`} aria-label={d.acierto ? 'Acierto' : 'Fallo'}>
                    {d.acierto ? '✓' : '✕'}
                  </span>
                  {i + 1}
                </td>
                <th scope="row" className="tabla__pregunta">
                  <TextoCodigo texto={d.pregunta.enunciado} />
                  {!d.acierto && (
                    <span className="tabla__correcta">
                      {d.elegida === null ? 'Sin responder. ' : ''}Correcta: {LETRAS[d.pregunta.correcta]}){' '}
                      <TextoCodigo texto={d.pregunta.opciones[d.pregunta.correcta]} />
                    </span>
                  )}
                </th>
                <td>{d.elegida === null ? '—' : `${d.segundos.toLocaleString('es-ES')} s`}</td>
                <td>{d.base}</td>
                <td>{d.rapidez ? `+${d.rapidez}` : '0'}</td>
                <td>{d.multiplicador > 1 ? `×${String(d.multiplicador).replace('.', ',')}` : '—'}</td>
                <td>
                  <strong>{d.total}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="resultados__acciones">
        <button type="button" className="btn btn--acento" onClick={onRepetir}>
          Jugar otra vez
        </button>
        <Link to="/ranking" className="btn btn--oscuro">
          Ver ranking
        </Link>
        <Link to="/temario" className="btn btn--oscuro">
          Otro módulo
        </Link>
      </div>
    </section>
  );
}
