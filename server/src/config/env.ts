import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  MONGODB_URI: z.string().default('mongodb://127.0.0.1:27017/civicsight'),
  POSTGRES_URL: z.string().optional(),
  AI_SERVICE_URL: z.string().url().optional(),
  AI_SERVICE_TOKEN: z.string().min(16).optional(),
  AI_SERVICE_TIMEOUT_MS: z.coerce.number().default(120000),
  UPLOAD_DIR: z.string().default('./uploads'),
  // 'fs' keeps files on local disk. 'gridfs' stores them in MongoDB, for hosts with an ephemeral disk (e.g. Render free).
  STORAGE_DRIVER: z.enum(['fs', 'gridfs']).default('fs'),
  // Number of reverse proxies in front of the API (used for client IP and rate limits). 1 = a single proxy.
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),
  MAX_IMAGE_MB: z.coerce.number().default(15),
  MAX_VIDEO_MB: z.coerce.number().default(200),
  REDIS_URL: z.string().optional(),
  RUN_WORKERS: z.enum(['true', 'false']).default('true'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(7),
  CLIENT_ORIGIN: z.string().default('http://localhost:5173'),
  COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
  ALLOW_PUBLIC_REGISTRATION: z.enum(['true', 'false']).default('true'),
  // External data intelligence (Phase 5). Sources without credentials report `not_configured`; nothing is faked.
  EXTERNAL_DATA_ENABLED: z.enum(['true', 'false']).default('true'),
  EXTERNAL_TIMEOUT_MS: z.coerce.number().default(15000),
  EVIDENCE_CACHE_MINUTES: z.coerce.number().default(30),
  OPEN_METEO_URL: z.string().url().default('https://api.open-meteo.com'),
  OPEN_METEO_AIR_QUALITY_URL: z.string().url().default('https://air-quality-api.open-meteo.com'),
  OPEN_METEO_FLOOD_URL: z.string().url().default('https://flood-api.open-meteo.com'),
  OVERPASS_URL: z.string().url().default('https://overpass-api.de/api/interpreter'),
  DATA_GOV_IN_API_KEY: z.string().min(8).optional(),
  DATA_GOV_IN_URL: z.string().url().default('https://api.data.gov.in'),
  // Phase 7: optional providers. Absent => the feature reports not_configured; nothing is simulated.
  LLM_API_KEY: z.string().min(8).optional(),
  LLM_MODEL: z.string().optional(),
  LLM_BASE_URL: z.string().url().default('https://api.anthropic.com'),
  LLM_TIMEOUT_MS: z.coerce.number().default(60000),
  EMBEDDINGS_URL: z.string().url().optional(),
  EMBEDDINGS_API_KEY: z.string().min(8).optional(),
  EMBEDDINGS_MODEL: z.string().optional(),
  QDRANT_URL: z.string().url().optional(),
  QDRANT_API_KEY: z.string().min(8).optional(),
  QDRANT_COLLECTION: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).default('civicsight_knowledge'),
  // Optional MQTT bridge for sensors. Unset = bridge off (HTTP ingest still works).
  MQTT_URL: z.string().regex(/^(mqtt|mqtts|ws|wss):\/\/.+/).optional(),
  MQTT_USERNAME: z.string().optional(),
  MQTT_PASSWORD: z.string().optional(),
  MQTT_TOPIC: z.string().min(1).max(200).regex(/^[A-Za-z0-9_\-\/]+$/).default('civicsight/ingest'),
  LOG_LEVEL: z.string().default('info'),
});

// Empty strings (e.g. unset docker-compose substitutions) mean "not configured".
const parsed = schema.safeParse(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== '')));
if (!parsed.success) {
  // Print only field names/messages, never values.
  const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n  ');
  throw new Error(`Invalid environment configuration:\n  ${issues}`);
}
export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
