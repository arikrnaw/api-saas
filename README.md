# api-saas (Multi-Service SaaS Control Plane Boilerplate)

Control plane SaaS generik untuk mengelola **banyak service (`api-kind-saas`)** sekaligus (misalnya HRIS, POS, Inventory, CRM, Logistics, dll.) beserta **database PostgreSQL terisolasi per pasangan `(client, service)`**.

## Fitur Utama

- **Service Registry (`/api/v1/services`)**: Daftarkan sebanyak mungkin aplikasi `api-kind-saas`, masing-masing dengan `code`, `internal_url`, `db_prefix`, timeout, default cluster, dan optional custom internal/provisioning keys.
- **Multi-Service & Multi-DB per Client (`/api/v1/clients/:id/services`)**:
  - Satu client (`acme`) dapat memiliki banyak database dari berbagai service (mis. `starter_acme`, `hris_acme`, `pos_acme`) bahkan di cluster PostgreSQL berbeda.
  - Provisioning otomatis lewat RabbitMQ worker (`saas-worker`): create roles (`_owner`, `_app`) → create database → grant privileges → panggil `api-kind-saas` `/internal/tenants/:id/migrate` → `/seed` → `/verify` → aktifkan tenant.
  - Lifecycle per `(client, service)`: suspend/activate, rotate DB password, repair permissions, move database antar cluster (`pg_dump`/`pg_restore`), reset/reveal system user, dan deprovision dengan backup.
- **Plans & Subscriptions per Service**: Paket langganan dengan generic `limits` (JSONB) dan `features` (JSONB) per service.
- **Migration Rollout per Service (`/api/v1/migrations`)**: Rollout migrasi ke semua tenant aktif milik service tertentu + retry yang gagal.
- **Internal Tenant Resolution (`/internal/services/:service_code/tenants/...`)**: Endpoint untuk `api-kind-saas` mengambil konfigurasi DB tenant terenkripsi (AES-256-GCM) dengan cache Redis.

## Menjalankan Secara Lokal

```bash
cp .env.example .env
npm install
npm run migrate
npm run seed

# Terminal 1: Control Plane API (port 9061)
npm run dev:api

# Terminal 2: Provisioning Worker (health port 3100)
npm run dev:worker
```

Swagger UI tersedia di `http://localhost:9061/documentation`.

## Alur Menambah `api-kind-saas` Baru

1. Clone/copy folder `api-kind-saas` (mis. menjadi `api-hris`), set `SERVICE_CODE=hris` dan `APP_PORT=9071` di `.env`.
2. Daftarkan di `api-saas`:
   ```http
   POST /api/v1/services
   {
     "code": "hris",
     "name": "HRIS Service",
     "internal_url": "http://localhost:9071/internal",
     "db_prefix": "hris"
   }
   ```
3. Buat plan default untuk service tersebut (`POST /api/v1/plans` dengan `service_code: "hris", code: "default", is_default: true`).
4. Pasang service ke client baru (`POST /api/v1/clients`) atau client yang sudah ada (`POST /api/v1/clients/:id/services`).
