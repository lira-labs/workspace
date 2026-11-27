'use strict';

/**
 * Vercel Serverless Function: GET / POST /api/telemetry
 * Coleta observações reais de espera/lotação (`demand_observations`) e expõe
 * métricas agregadas e último ciclo de treino (`training_runs`) para o GrafoParada.
 */

const {
  getReadyDb,
  sendJson,
  handleOptions,
  applyCorsHeaders,
  validateOrigin,
  validateJsonContentType,
  isAllowedOrigin,
  getHeader,
  hasExplicitSyncHeader,
  verifySyncToken,
  resolveAuthenticatedSession,
  readJsonBody,
  TELEMETRY_MAX_JSON_BODY_BYTES,
  getQueryParam,
  sanitizeText,
  toNullableText,
  toNullableNumber,
  toNullableInt,
  toNullableBool,
  toNullableIso
} = require('./_db');

// Limites de domínio coerentes com o ciclo diário de operação (24h = 1440 min),
// schema INTEGER (32 bits) do Postgres e malha metropolitana RMR.
const MAX_WAIT_MINUTES = 1440;
const MIN_DELAY_MINUTES = -1440;
const MAX_DELAY_MINUTES = 1440;
const MAX_MAE_MINUTES = 1440;
const MAX_DATASET_COUNT = 100000000;
const MAX_LINES_COVERED = 10000;
const MAX_CONFIDENCE_VALUE = 100;

function pickPublicTrainingRun(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id ?? null,
    dataset_rows: row.dataset_rows ?? null,
    real_observations: row.real_observations ?? null,
    lines_covered: row.lines_covered ?? null,
    stgcn_mae: row.stgcn_mae ?? null,
    ols_mae: row.ols_mae ?? null,
    persistence_mae: row.persistence_mae ?? null,
    weights_hash: row.weights_hash ?? null,
    created_at: row.created_at ?? null
  };
}

const LAYA_FEEDBACK_FIELDS = [
  'query',
  'utterance',
  'text',
  'user_query',
  'understood',
  'matched_intent',
  'intent',
  'confidence',
  'reason',
  'feedback',
  'notes',
  'channel',
  'context',
  'suggested_intent',
  'stop_name',
  'route_label',
  'source'
];

function buildEventPayloadJson(body, eventType) {
  if (typeof body.payload_json === 'string') {
    return toNullableText(body.payload_json, 8000);
  }
  if (body.payload !== undefined && body.payload !== null) {
    if (typeof body.payload === 'string') {
      return toNullableText(body.payload, 8000);
    }
    try {
      return JSON.stringify(body.payload).slice(0, 8000);
    } catch (_) {
      return null;
    }
  }
  if (eventType === 'laya_query_feedback') {
    const layaPayload = {};
    let hasField = false;
    for (const key of LAYA_FEEDBACK_FIELDS) {
      const val = body[key];
      if (val !== undefined && val !== null && val !== '') {
        layaPayload[key] = typeof val === 'string' ? val.trim().slice(0, 1000) : val;
        hasField = true;
      }
    }
    if (hasField) {
      try {
        return JSON.stringify(layaPayload).slice(0, 8000);
      } catch (_) {
        return null;
      }
    }
  }
  return null;
}

async function resolveTelemetryUserId(sql, req, suppliedUserId) {
  if (!sql) {
    if (suppliedUserId) {
      return {
        ok: false,
        status: 403,
        error: 'forbidden_user_id_override',
        message: 'Identificador de usuário enviado pelo cliente não autentica telemetria sem sessão ativa.'
      };
    }
    return { ok: true, userId: null };
  }

  const auth = await resolveAuthenticatedSession(sql, req);
  if (auth.authenticated) {
    if (suppliedUserId && suppliedUserId !== auth.session.user_id) {
      return {
        ok: false,
        status: 403,
        error: 'forbidden_cross_user',
        message: 'Não é permitido enviar telemetria em nome de outro usuário.'
      };
    }
    return { ok: true, userId: auth.session.user_id };
  }

  if (suppliedUserId) {
    return {
      ok: false,
      status: 403,
      error: 'forbidden_user_id_override',
      message: 'Identificador de usuário enviado pelo cliente não autentica telemetria; omita user_id para envio anônimo.'
    };
  }

  return { ok: true, userId: null };
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    handleOptions(res, 'GET, POST, OPTIONS', req);
    return;
  }

  applyCorsHeaders(req, res, 'GET, POST, OPTIONS');

  if (req.method === 'GET') {
    const detailMode = getQueryParam(req, 'detail').toLowerCase();
    const wantsRaw = detailMode === 'raw';
    const hasSyncHeader = hasExplicitSyncHeader(req);
    if (wantsRaw || hasSyncHeader) {
      const auth = verifySyncToken(req);
      if (!auth.ok) {
        sendJson(res, auth.status, {
          ok: false,
          error: auth.error,
          message: auth.message
        });
        return;
      }
    }

    try {
      const { sql, reason } = await getReadyDb();
      if (!sql) {
        const offlinePayload = {
          ok: true,
          available: false,
          db_configured: false,
          reason,
          storage: 'client_local',
          detail_scope: wantsRaw ? 'raw' : 'public_summary',
          counts: {
            users: 0,
            routines: 0,
            demand_observations: 0,
            training_runs: 0,
            app_events: 0,
            laya_query_feedback: 0
          },
          latest_training_run: null
        };
        if (wantsRaw) {
          offlinePayload.recent_observations = [];
          offlinePayload.recent_app_events = [];
          offlinePayload.laya_query_feedback = [];
        }
        sendJson(res, 200, offlinePayload);
        return;
      }

      const [
        userCnt,
        routineCnt,
        obsCnt,
        runCnt,
        appEventsCnt,
        layaFeedbackCnt,
        latestRunRows
      ] = await Promise.all([
        sql`SELECT COUNT(*)::int AS total FROM users`,
        sql`SELECT COUNT(*)::int AS total FROM routines`,
        sql`SELECT COUNT(*)::int AS total FROM demand_observations`,
        sql`SELECT COUNT(*)::int AS total FROM training_runs`,
        sql`SELECT COUNT(*)::int AS total FROM app_events`,
        sql`SELECT COUNT(*)::int AS total FROM app_events WHERE event_type = 'laya_query_feedback'`,
        wantsRaw
          ? sql`SELECT * FROM training_runs ORDER BY id DESC LIMIT 1`
          : sql`
              SELECT id, dataset_rows, real_observations, lines_covered,
                     stgcn_mae, ols_mae, persistence_mae, weights_hash, created_at
              FROM training_runs
              ORDER BY id DESC
              LIMIT 1
            `
      ]);

      const basePayload = {
        ok: true,
        available: true,
        db_configured: true,
        storage: 'neon_postgres',
        detail_scope: wantsRaw ? 'raw' : 'public_summary',
        counts: {
          users: Number(userCnt[0] && userCnt[0].total) || 0,
          routines: Number(routineCnt[0] && routineCnt[0].total) || 0,
          demand_observations: Number(obsCnt[0] && obsCnt[0].total) || 0,
          training_runs: Number(runCnt[0] && runCnt[0].total) || 0,
          app_events: Number(appEventsCnt[0] && appEventsCnt[0].total) || 0,
          laya_query_feedback: Number(layaFeedbackCnt[0] && layaFeedbackCnt[0].total) || 0
        },
        latest_training_run: wantsRaw
          ? (latestRunRows[0] || null)
          : pickPublicTrainingRun(latestRunRows[0])
      };

      if (!wantsRaw) {
        sendJson(res, 200, basePayload);
        return;
      }

      const routeCode = getQueryParam(req, 'route_code');
      const eventType = sanitizeText(getQueryParam(req, 'event_type'), 80);
      const sinceIso = toNullableIso(getQueryParam(req, 'since'));
      const rawLimit = toNullableInt(getQueryParam(req, 'limit'));
      const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 500) : 100;

      let obsQuery;
      if (routeCode && sinceIso) {
        obsQuery = sql`
          SELECT * FROM demand_observations
          WHERE route_code = ${routeCode} AND created_at >= ${sinceIso}
          ORDER BY id DESC
          LIMIT ${limit}
        `;
      } else if (routeCode) {
        obsQuery = sql`
          SELECT * FROM demand_observations
          WHERE route_code = ${routeCode}
          ORDER BY id DESC
          LIMIT ${limit}
        `;
      } else if (sinceIso) {
        obsQuery = sql`
          SELECT * FROM demand_observations
          WHERE created_at >= ${sinceIso}
          ORDER BY id DESC
          LIMIT ${limit}
        `;
      } else {
        obsQuery = sql`
          SELECT * FROM demand_observations
          ORDER BY id DESC
          LIMIT ${limit}
        `;
      }

      let eventsQuery;
      if (eventType && sinceIso) {
        eventsQuery = sql`
          SELECT * FROM app_events
          WHERE event_type = ${eventType} AND created_at >= ${sinceIso}
          ORDER BY id DESC
          LIMIT ${limit}
        `;
      } else if (eventType) {
        eventsQuery = sql`
          SELECT * FROM app_events
          WHERE event_type = ${eventType}
          ORDER BY id DESC
          LIMIT ${limit}
        `;
      } else if (sinceIso) {
        eventsQuery = sql`
          SELECT * FROM app_events
          WHERE created_at >= ${sinceIso}
          ORDER BY id DESC
          LIMIT ${limit}
        `;
      } else {
        eventsQuery = sql`
          SELECT * FROM app_events
          ORDER BY id DESC
          LIMIT ${limit}
        `;
      }

      const layaFeedbackQuery = sinceIso
        ? sql`
            SELECT * FROM app_events
            WHERE event_type = 'laya_query_feedback' AND created_at >= ${sinceIso}
            ORDER BY id DESC
            LIMIT ${limit}
          `
        : sql`
            SELECT * FROM app_events
            WHERE event_type = 'laya_query_feedback'
            ORDER BY id DESC
            LIMIT ${limit}
          `;

      const [obsRows, eventRows, layaFeedbackRows] = await Promise.all([
        obsQuery,
        eventsQuery,
        layaFeedbackQuery
      ]);

      sendJson(res, 200, {
        ...basePayload,
        recent_observations: obsRows,
        recent_app_events: eventRows,
        laya_query_feedback: layaFeedbackRows
      });
    } catch (err) {
      console.error('[api/telemetry GET] error:', err && err.message ? err.message : err);
      sendJson(res, 503, {
        ok: false,
        available: false,
        db_configured: true,
        reason: 'db_query_error',
        storage: 'client_local'
      });
    }
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }

  const secFetchSite = getHeader(req, 'sec-fetch-site').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    sendJson(res, 403, {
      ok: false,
      error: 'cross_site_forbidden',
      message: 'Requisições cross-site não são permitidas.'
    });
    return;
  }

  const rawOrigin = getHeader(req, 'origin').trim();
  if (rawOrigin && !isAllowedOrigin(rawOrigin, req)) {
    sendJson(res, 403, {
      ok: false,
      error: 'invalid_origin',
      message: 'Origem não autorizada para esta operação.'
    });
    return;
  }

  const ctCheck = validateJsonContentType(req);
  if (!ctCheck.ok) {
    sendJson(res, ctCheck.status, {
      ok: false,
      error: ctCheck.error,
      message: ctCheck.message
    });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req, { maxBytes: TELEMETRY_MAX_JSON_BODY_BYTES });
  } catch (err) {
    if (err && err.code === 'payload_too_large') {
      sendJson(res, 413, {
        ok: false,
        error: 'payload_too_large',
        message: 'Corpo da requisição excede o limite permitido.'
      });
      return;
    }
    sendJson(res, 400, { ok: false, error: 'invalid_json' });
    return;
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendJson(res, 400, { ok: false, error: 'invalid_request' });
    return;
  }

  if (sanitizeText(body.kind, 40) === 'training_run') {
    const auth = verifySyncToken(req);
    if (!auth.ok) {
      sendJson(res, auth.status, {
        ok: false,
        error: auth.error,
        message: auth.message
      });
      return;
    }

    const weightsHash = sanitizeText(body.weights_hash, 128);
    const stgcnMae = toNullableNumber(body.stgcn_mae);
    if (!weightsHash || stgcnMae === null || Number.isNaN(stgcnMae) || stgcnMae < 0) {
      sendJson(res, 400, {
        ok: false,
        error: 'invalid_training_run',
        message: 'Campos weights_hash e stgcn_mae numéricos válidos são obrigatórios.'
      });
      return;
    }

    const datasetRows =
      body.dataset_rows !== undefined && body.dataset_rows !== null && body.dataset_rows !== ''
        ? toNullableInt(body.dataset_rows)
        : 0;
    const realObservations =
      body.real_observations !== undefined && body.real_observations !== null && body.real_observations !== ''
        ? toNullableInt(body.real_observations)
        : 0;
    const linesCovered =
      body.lines_covered !== undefined && body.lines_covered !== null && body.lines_covered !== ''
        ? toNullableInt(body.lines_covered)
        : 0;
    const olsMae =
      body.ols_mae !== undefined && body.ols_mae !== null && body.ols_mae !== ''
        ? toNullableNumber(body.ols_mae)
        : 0;
    const persistenceMae =
      body.persistence_mae !== undefined && body.persistence_mae !== null && body.persistence_mae !== ''
        ? toNullableNumber(body.persistence_mae)
        : 0;

    if (
      stgcnMae > MAX_MAE_MINUTES ||
      Number.isNaN(datasetRows) ||
      Number.isNaN(realObservations) ||
      Number.isNaN(linesCovered) ||
      Number.isNaN(olsMae) ||
      Number.isNaN(persistenceMae) ||
      datasetRows < 0 ||
      datasetRows > MAX_DATASET_COUNT ||
      realObservations < 0 ||
      realObservations > MAX_DATASET_COUNT ||
      linesCovered < 0 ||
      linesCovered > MAX_LINES_COVERED ||
      olsMae < 0 ||
      olsMae > MAX_MAE_MINUTES ||
      persistenceMae < 0 ||
      persistenceMae > MAX_MAE_MINUTES
    ) {
      sendJson(res, 400, { ok: false, error: 'invalid_metrics' });
      return;
    }

    const explicitCreatedAt = toNullableIso(body.created_at);
    const localTrainingRun = {
      dataset_rows: datasetRows,
      real_observations: realObservations,
      lines_covered: linesCovered,
      stgcn_mae: stgcnMae,
      ols_mae: olsMae,
      persistence_mae: persistenceMae,
      weights_hash: weightsHash,
      notes: toNullableText(body.notes, 500),
      created_at: explicitCreatedAt || new Date().toISOString()
    };

    try {
      const { sql, reason } = await getReadyDb();
      if (!sql) {
        sendJson(res, 202, {
          ok: true,
          persisted: 'client_local_pending_db',
          db_configured: false,
          available: false,
          storage: 'client_local',
          kind: 'training_run',
          reason,
          training_run: localTrainingRun
        });
        return;
      }

      const rows = explicitCreatedAt
        ? await sql`
            INSERT INTO training_runs (
              dataset_rows, real_observations, lines_covered,
              stgcn_mae, ols_mae, persistence_mae,
              weights_hash, notes, created_at
            ) VALUES (
              ${localTrainingRun.dataset_rows},
              ${localTrainingRun.real_observations},
              ${localTrainingRun.lines_covered},
              ${localTrainingRun.stgcn_mae},
              ${localTrainingRun.ols_mae},
              ${localTrainingRun.persistence_mae},
              ${localTrainingRun.weights_hash},
              ${localTrainingRun.notes},
              ${localTrainingRun.created_at}
            )
            ON CONFLICT (weights_hash, created_at) DO NOTHING
            RETURNING *
          `
        : await sql`
            INSERT INTO training_runs (
              dataset_rows, real_observations, lines_covered,
              stgcn_mae, ols_mae, persistence_mae,
              weights_hash, notes, created_at
            ) VALUES (
              ${localTrainingRun.dataset_rows},
              ${localTrainingRun.real_observations},
              ${localTrainingRun.lines_covered},
              ${localTrainingRun.stgcn_mae},
              ${localTrainingRun.ols_mae},
              ${localTrainingRun.persistence_mae},
              ${localTrainingRun.weights_hash},
              ${localTrainingRun.notes},
              ${localTrainingRun.created_at}
            )
            RETURNING *
          `;

      if (explicitCreatedAt && (!Array.isArray(rows) || !rows[0])) {
        const existingRows = await sql`
          SELECT * FROM training_runs
          WHERE weights_hash = ${localTrainingRun.weights_hash}
            AND created_at = ${explicitCreatedAt}
          ORDER BY id DESC
          LIMIT 1
        `;
        if (!Array.isArray(existingRows) || !existingRows[0]) {
          throw new Error('training_run conflict without persisted record');
        }
        sendJson(res, 200, {
          ok: true,
          persisted: 'neon_postgres',
          db_configured: true,
          available: true,
          storage: 'neon_postgres',
          kind: 'training_run',
          deduplicated: true,
          training_run: existingRows[0]
        });
        return;
      }

      sendJson(res, 201, {
        ok: true,
        persisted: 'neon_postgres',
        db_configured: true,
        available: true,
        storage: 'neon_postgres',
        kind: 'training_run',
        deduplicated: false,
        training_run: rows[0] || localTrainingRun
      });
    } catch (err) {
      console.error('[api/telemetry POST training_run] error:', err && err.message ? err.message : err);
      sendJson(res, 503, {
        ok: false,
        persisted: 'client_local_pending_db',
        db_configured: true,
        available: false,
        storage: 'client_local',
        kind: 'training_run',
        reason: 'db_query_error',
        training_run: localTrainingRun
      });
    }
    return;
  }

  const originCheck = validateOrigin(req);
  if (!originCheck.ok) {
    sendJson(res, originCheck.status, {
      ok: false,
      error: originCheck.error,
      message: originCheck.message
    });
    return;
  }

  const suppliedUserId = toNullableText(body.user_id, 80);
  const eventType = sanitizeText(body.event_type, 80);
  if (eventType) {
    if (body.confidence !== undefined && body.confidence !== null && body.confidence !== '') {
      const conf = toNullableNumber(body.confidence);
      if (Number.isNaN(conf) || conf < 0 || conf > MAX_CONFIDENCE_VALUE) {
        sendJson(res, 400, { ok: false, error: 'invalid_metrics' });
        return;
      }
    }

    let payloadJson = null;
    if (typeof body.payload_json === 'string') {
      payloadJson = toNullableText(body.payload_json, 8000);
    } else if (body.payload !== undefined && body.payload !== null) {
      try {
        payloadJson = JSON.stringify(body.payload).slice(0, 8000);
      } catch (_) {
        payloadJson = null;
      }
    }

    if (payloadJson === null) {
      payloadJson = buildEventPayloadJson(body, eventType);
    }

    const baseEvent = {
      user_id: null,
      event_type: eventType,
      route_code: toNullableText(body.route_code, 32),
      stop_id: toNullableText(body.stop_id, 64),
      payload_json: payloadJson,
      created_at: toNullableIso(body.created_at) || new Date().toISOString()
    };

    try {
      const { sql, reason } = await getReadyDb();
      const userCheck = await resolveTelemetryUserId(sql, req, suppliedUserId);
      if (!userCheck.ok) {
        sendJson(res, userCheck.status, {
          ok: false,
          error: userCheck.error,
          message: userCheck.message
        });
        return;
      }

      const localEvent = { ...baseEvent, user_id: userCheck.userId };
      if (!sql) {
        sendJson(res, 202, {
          ok: true,
          persisted: 'client_local_pending_db',
          db_configured: false,
          available: false,
          storage: 'client_local',
          reason,
          record: localEvent
        });
        return;
      }

      const rows = await sql`
        INSERT INTO app_events (
          user_id, event_type, route_code, stop_id, payload_json, created_at
        ) VALUES (
          ${localEvent.user_id}, ${localEvent.event_type}, ${localEvent.route_code},
          ${localEvent.stop_id}, ${localEvent.payload_json}, ${localEvent.created_at}
        )
        RETURNING *
      `;

      sendJson(res, 201, {
        ok: true,
        persisted: 'neon_postgres',
        db_configured: true,
        available: true,
        storage: 'neon_postgres',
        record: rows[0] || localEvent
      });
    } catch (err) {
      console.error('[api/telemetry POST event] error:', err && err.message ? err.message : err);
      sendJson(res, 503, {
        ok: false,
        persisted: 'client_local_pending_db',
        db_configured: true,
        available: false,
        storage: 'client_local',
        reason: 'db_query_error',
        record: baseEvent
      });
    }
    return;
  }

  const routeCode = sanitizeText(body.route_code, 32);
  const source = sanitizeText(body.source, 80);
  if (!routeCode || !source) {
    sendJson(res, 400, {
      ok: false,
      error: 'missing_required_fields',
      message: 'Campos route_code e source são obrigatórios.'
    });
    return;
  }

  const observedWait = toNullableNumber(body.observed_wait_min);
  const predictedWait = toNullableNumber(body.predicted_wait_min);
  const occupancyEst = toNullableInt(body.occupancy_est);
  const delayMin = toNullableNumber(body.delay_min);

  if (
    Number.isNaN(observedWait) ||
    Number.isNaN(predictedWait) ||
    Number.isNaN(occupancyEst) ||
    Number.isNaN(delayMin) ||
    (observedWait !== null && (observedWait < 0 || observedWait > MAX_WAIT_MINUTES)) ||
    (predictedWait !== null && (predictedWait < 0 || predictedWait > MAX_WAIT_MINUTES)) ||
    (occupancyEst !== null && (occupancyEst < 0 || occupancyEst > 100)) ||
    (delayMin !== null && (delayMin < MIN_DELAY_MINUTES || delayMin > MAX_DELAY_MINUTES))
  ) {
    sendJson(res, 400, { ok: false, error: 'invalid_metrics' });
    return;
  }

  const now = new Date().toISOString();
  const rawNotes = body.notes !== undefined && body.notes !== null ? body.notes : body.label;
  const baseRecord = {
    user_id: null,
    stop_id: toNullableText(body.stop_id, 64),
    route_code: routeCode,
    direction: toNullableText(body.direction, 24),
    observed_wait_min: observedWait,
    predicted_wait_min: predictedWait,
    occupancy_est: occupancyEst,
    delay_min: delayMin,
    wait_report_type: toNullableText(body.wait_report_type, 64),
    ti_hub_id: toNullableText(body.ti_hub_id, 64),
    transfer_ok: toNullableBool(body.transfer_ok),
    notes: toNullableText(rawNotes, 500),
    source,
    created_at: now
  };

  try {
    const { sql, reason } = await getReadyDb();
    const userCheck = await resolveTelemetryUserId(sql, req, suppliedUserId);
    if (!userCheck.ok) {
      sendJson(res, userCheck.status, {
        ok: false,
        error: userCheck.error,
        message: userCheck.message
      });
      return;
    }

    const localRecord = { ...baseRecord, user_id: userCheck.userId };
    if (!sql) {
      sendJson(res, 202, {
        ok: true,
        persisted: 'client_local_pending_db',
        db_configured: false,
        available: false,
        storage: 'client_local',
        reason,
        record: localRecord
      });
      return;
    }

    const rows = await sql`
      INSERT INTO demand_observations (
        user_id, stop_id, route_code, direction,
        observed_wait_min, predicted_wait_min, occupancy_est,
        delay_min, wait_report_type, ti_hub_id, transfer_ok, notes,
        source, created_at
      ) VALUES (
        ${localRecord.user_id}, ${localRecord.stop_id}, ${localRecord.route_code},
        ${localRecord.direction}, ${localRecord.observed_wait_min}, ${localRecord.predicted_wait_min},
        ${localRecord.occupancy_est}, ${localRecord.delay_min}, ${localRecord.wait_report_type},
        ${localRecord.ti_hub_id}, ${localRecord.transfer_ok}, ${localRecord.notes},
        ${localRecord.source}, ${localRecord.created_at}
      )
      RETURNING *
    `;

    sendJson(res, 201, {
      ok: true,
      persisted: 'neon_postgres',
      db_configured: true,
      available: true,
      storage: 'neon_postgres',
      record: rows[0] || localRecord
    });
  } catch (err) {
    console.error('[api/telemetry POST] error:', err && err.message ? err.message : err);
    sendJson(res, 503, {
      ok: false,
      persisted: 'client_local_pending_db',
      db_configured: true,
      available: false,
      storage: 'client_local',
      reason: 'db_query_error',
      record: baseRecord
    });
  }
};
