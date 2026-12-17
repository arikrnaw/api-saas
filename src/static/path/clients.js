/**
 * Swagger API Path Definitions for Clients Module
 */
const {
  ref, response, param, dataResponse, jsonBody, listBody, errorBody, bearer,
} = require('../helpers')

const tags = ['Clients']
const idParam = param('IdParam')

const clientPaths = {
  '/clients/list': {
    post: {
      tags,
      summary: 'List client',
      description: '**Role:** semua admin. Termasuk ringkasan DB, subscription berjalan, dan plan.',
      security: bearer,
      requestBody: listBody({
        status: {
          oneOf: [
            { type: 'string', enum: ['provisioning', 'provisioning_failed', 'active', 'suspended', 'migrating', 'deprovisioning', 'deleted'] },
            { type: 'array', items: { type: 'string', enum: ['provisioning', 'provisioning_failed', 'active', 'suspended', 'migrating', 'deprovisioning', 'deleted'] } },
          ],
          description: 'Satu status atau array, mis. ["active", "suspended"]',
        },
        search: { type: 'string', description: 'Cari di client_code / nama / email' },
        cluster_id: { type: 'string', format: 'uuid' },
        plan_code: { type: 'string' },
        sort: {
          type: 'string', enum: ['created_at', 'client_code', 'name', 'status'], default: 'created_at', description: 'Kolom urutan (arah ditentukan sort_by)',
        },
      }, {
        paginated: true,
        example: {
          page: 1, limit: 20, status: ['active', 'suspended'], search: 'acme', sort: 'created_at', sort_by: 'DESC',
        }
      }),
      responses: {
        200: dataResponse('OK', { type: 'array', items: ref('ClientListItem') }, { paginated: true }),
        401: response('Unauthorized'),
      },
    },
  },
  '/clients': {
    post: {
      tags,
      summary: 'Buat client + config DB + job provisioning',
      description: '**Role:** superadmin, operator.\n\n'
        + 'Dalam **satu transaksi**: insert `clients` (status provisioning), `subscriptions`, `tenant_db_configs` (password random terenkripsi), '
        + '`provisioning_jobs` + 7 `provisioning_steps`, dan `outbox_events`. Lalu `db_clusters.tenant_count + 1`.\n\n'
        + '`plan_code` kosong → plan default; `cluster_id` kosong → cluster default (jika penuh / tidak aktif → cluster aktif dengan tenant paling sedikit). '
        + 'Plan default tanpa `subscription` → subscription `active` tanpa `end_date`.\n\n'
        + 'Response **202** + `job_id`. Pantau dengan `GET /provisioning-jobs/{job_id}`.',
      security: bearer,
      requestBody: jsonBody('ClientCreateRequest', undefined, {
        examples: {
          default: {
            summary: 'Plan & cluster default (subscription active tanpa batas waktu)',
            value: {
              client_code: 'ogo',
              name: 'OGO Logistics',
              email: 'admin@ogo.co.id',
            },
          },
          custom: {
            summary: 'Pilih plan & cluster sendiri',
            value: {
              client_code: 'ogo',
              name: 'OGO Logistics',
              legal_name: 'PT Owngo Logistics Indonesia',
              email: 'admin@ogo.co.id',
              phone: '0812xxxx',
              plan_code: 'pro',
              subscription: { status: 'trial', start_date: '2026-11-10', trial_end_date: '2026-12-10' },
              cluster_id: '9f8e7d6c-5b4a-4321-8fed-cba987654321',
              settings: { timezone: 'Asia/Jakarta' },
            },
          },
        },
      }),
      responses: {
        202: dataResponse('Client dibuat, provisioning dijadwalkan', ref('ClientCreateResponse')),
        401: response('Unauthorized'),
        403: response('Forbidden'),
        409: {
          description: 'Kode dipakai / tidak ada cluster tersedia',
          content: {
            'application/json': {
              schema: ref('ErrorResponse'),
              examples: {
                codeTaken: {
                  summary: 'client_code sudah dipakai',
                  value: { success: false, error: { code: 'CLIENT_CODE_TAKEN', message: 'Kode client sudah dipakai.', http_status: 409 } },
                },
                noCluster: {
                  summary: 'Semua cluster penuh / tidak aktif',
                  value: { success: false, error: { code: 'NO_CLUSTER_AVAILABLE', message: 'Tidak ada cluster aktif yang masih punya kapasitas.', http_status: 409 } },
                },
              },
            },
          },
        },
        422: response('ValidationError'),
      },
    },
  },
  '/clients/{id}': {
    get: {
      tags,
      summary: 'Detail client',
      description: '**Role:** semua admin. Client + subscription berjalan + ringkasan DB (tanpa password) + job terakhir.',
      security: bearer,
      parameters: [idParam],
      responses: {
        200: dataResponse('OK', ref('ClientDetail')),
        401: response('Unauthorized'),
        404: errorBody('Client tidak ditemukan', 'CLIENT_NOT_FOUND', 'Client tidak ditemukan.', 404),
      },
    },
    patch: {
      tags,
      summary: 'Ubah profil client',
      description: '**Role:** superadmin, operator. Cache tenant dihapus.',
      security: bearer,
      parameters: [idParam],
      requestBody: jsonBody('ClientUpdateRequest', { name: 'OGO Logistics Indonesia', phone: '0813xxxx' }),
      responses: {
        200: dataResponse('Client diperbarui', ref('Client')),
        401: response('Unauthorized'),
        403: response('Forbidden'),
        404: errorBody('Client tidak ditemukan', 'CLIENT_NOT_FOUND', 'Client tidak ditemukan.', 404),
        422: response('ValidationError'),
      },
    },
  },
  '/clients/{id}/status': {
    patch: {
      tags,
      summary: 'Suspend / activate client',
      description: '**Role:** superadmin, operator. Hanya active ↔ suspended. Cache Redis dihapus dan event `tenant-invalidate` dipublish, sehingga logistics-api menutup pool tenant.',
      security: bearer,
      parameters: [idParam],
      requestBody: jsonBody('ClientStatusRequest', undefined, {
        examples: {
          suspend: { summary: 'Suspend', value: { status: 'suspended', reason: 'Tagihan belum dibayar' } },
          activate: { summary: 'Activate', value: { status: 'active' } },
        },
      }),
      responses: {
        200: dataResponse('Status diperbarui', ref('Client')),
        401: response('Unauthorized'),
        403: response('Forbidden'),
        404: errorBody('Client tidak ditemukan', 'CLIENT_NOT_FOUND', 'Client tidak ditemukan.', 404),
        409: errorBody('Transisi status tidak valid', 'INVALID_STATE', 'Aksi tidak bisa dilakukan pada status saat ini.', 409, { from: 'provisioning', to: 'suspended' }),
        422: response('ValidationError'),
      },
    },
  },
  '/clients/{id}/deprovision': {
    post: {
      tags,
      summary: 'Offboarding client',
      description: '**Role:** superadmin, operator. Job `deprovision`: backup (opsional) → revoke connect & putus koneksi → drop database → drop role → '
        + 'client soft delete (status deleted), `tenant_count - 1`, cache dihapus.',
      security: bearer,
      parameters: [idParam],
      requestBody: jsonBody('DeprovisionRequest', { confirm_client_code: 'ogo', backup: true }),
      responses: {
        202: dataResponse('Job deprovision dijadwalkan', ref('JobAccepted')),
        401: response('Unauthorized'),
        403: response('Forbidden'),
        404: errorBody('Client tidak ditemukan', 'CLIENT_NOT_FOUND', 'Client tidak ditemukan.', 404),
        409: errorBody('Status tidak valid / ada job aktif', 'JOB_ALREADY_RUNNING', 'Masih ada job aktif untuk client ini.', 409),
        422: errorBody('confirm_client_code tidak cocok', 'VALIDATION_ERROR', 'Data tidak valid.', 422, [{ field: 'confirm_client_code', message: 'Harus sama dengan client_code' }]),
      },
    },
  },
  '/clients/{id}/db-config': {
    get: {
      tags,
      summary: 'Config DB tenant',
      description: '**Role:** semua admin. Tanpa password.',
      security: bearer,
      parameters: [idParam],
      responses: {
        200: dataResponse('OK', ref('TenantDbConfig')),
        401: response('Unauthorized'),
        404: response('NotFound'),
      },
    },
  },
  '/clients/{id}/rotate-db-password': {
    post: {
      tags,
      summary: 'Rotasi password DB',
      description: '**Role:** superadmin, operator. Job `rotate_password`: password baru role owner & app → ALTER ROLE → simpan terenkripsi → cache dihapus (logistics-api membuat pool baru).',
      security: bearer,
      parameters: [idParam],
      responses: {
        202: dataResponse('Job dijadwalkan', ref('JobAccepted')),
        401: response('Unauthorized'),
        403: response('Forbidden'),
        404: errorBody('Client tidak ditemukan', 'CLIENT_NOT_FOUND', 'Client tidak ditemukan.', 404),
        409: errorBody('Status tidak valid / ada job aktif', 'INVALID_STATE', 'Aksi tidak bisa dilakukan pada status saat ini.', 409),
      },
    },
  },
  '/clients/{id}/move': {
    post: {
      tags,
      summary: 'Pindah server database (move_tenant)',
      description: [
        '**Role:** superadmin. Memindahkan database client ke cluster lain. Kredensial role owner/app tidak berubah, hanya servernya.',
        '',
        'Langkah job `move_tenant`:',
        '1. `move_prepare`: cek cluster tujuan (aktif, masih ada kapasitas, server berbeda) dan rapikan kepemilikan di server lama.',
        '2. `move_freeze`: status client `migrating`. Aplikasi menerima 503 `MAINTENANCE`, koneksi aplikasi ke server lama diputus.',
        '3. `move_dump`: `pg_dump` dari server lama, file disimpan di `BACKUP_DIR`.',
        '4. `move_target_setup`: role, database, dan hak akses di server baru.',
        '5. `move_restore`: `pg_restore --no-owner --no-privileges --single-transaction` sebagai role owner.',
        '6. `move_repair`: `repair_permissions` di server baru.',
        '7. `move_compare`: jumlah baris setiap tabel harus sama di kedua server.',
        '8. `move_switch`: client menunjuk cluster baru (masih dibekukan).',
        '9. `verify`: logistics-api memverifikasi database baru.',
        '10. `move_finalize`: client dibuka lagi dengan status semula.',
        '',
        'Gagal di langkah mana pun: rollback otomatis (kembali ke cluster lama, database baru dihapus, client dibuka). '
          + 'Database di server lama **tidak dihapus**; SQL pembersihannya ada di `response_body` step `move_finalize`. '
          + 'Lama pembekuan tergantung ukuran database (dump + restore + hitung baris).',
      ].join('\n'),
      security: bearer,
      parameters: [idParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['target_cluster_id', 'confirm_client_code'],
              properties: {
                target_cluster_id: { type: 'string', format: 'uuid', description: 'Cluster tujuan (aktif, belum penuh, server berbeda)' },
                confirm_client_code: { type: 'string', description: 'Harus sama dengan client_code (konfirmasi)', example: 'ogo' },
              },
            },
          },
        },
      },
      responses: {
        202: dataResponse('Job dijadwalkan', ref('JobAccepted')),
        401: response('Unauthorized'),
        403: response('Forbidden'),
        404: errorBody('Client tidak ditemukan', 'CLIENT_NOT_FOUND', 'Client tidak ditemukan.', 404),
        409: errorBody('Status tidak valid / ada job aktif / cluster tidak tersedia', 'INVALID_STATE', 'Aksi tidak bisa dilakukan pada status saat ini.', 409),
        422: response('ValidationError'),
      },
    },
  },
  '/clients/{id}/repair-permissions': {
    post: {
      tags,
      summary: 'Perbaiki kepemilikan & hak akses DB',
      description: '**Role:** superadmin, operator. Job `repair_permissions`: semua tabel, view, sequence, function, dan enum di schema public '
        + 'dijadikan milik role owner tenant, hak DML role app diterapkan ulang, lalu logistics-api memverifikasi. Pakai setelah restore dump, '
        + 'pindah server, atau migrasi manual dengan user lain. Aman diulang. Langkah yang sama juga dijalankan otomatis di awal setiap rollout migrasi.\n\n'
        + 'Objek milik superuser (mis. `postgres`) tidak bisa diambil alih role provisioner: step gagal dengan kode `OWNERSHIP_BLOCKED` '
        + 'dan `detail.sql` berisi perintah yang perlu dijalankan superuser sekali, lalu job diulang.',
      security: bearer,
      parameters: [idParam],
      responses: {
        202: dataResponse('Job dijadwalkan', ref('JobAccepted')),
        401: response('Unauthorized'),
        403: response('Forbidden'),
        404: errorBody('Client tidak ditemukan', 'CLIENT_NOT_FOUND', 'Client tidak ditemukan.', 404),
        409: errorBody('Status tidak valid / ada job aktif', 'INVALID_STATE', 'Aksi tidak bisa dilakukan pada status saat ini.', 409),
      },
    },
  },
  '/clients/{id}/reveal-system-user': {
    post: {
      tags,
      summary: 'Lihat password ghost user',
      description: '**Role:** superadmin. Setiap pemanggilan tercatat di audit log (`client.reveal_system_user`). Response `Cache-Control: no-store`.',
      security: bearer,
      parameters: [idParam],
      responses: {
        200: dataResponse('OK', ref('SystemUserReveal')),
        401: response('Unauthorized'),
        403: response('Forbidden'),
        404: response('NotFound'),
      },
    },
  },
  '/clients/{id}/reset-system-user': {
    post: {
      tags,
      summary: 'Reset password ghost user',
      description: '**Role:** superadmin, operator. Job `reset_system_user`: password baru disimpan → worker memanggil logistics-api `/internal/tenants/{id}/system-user/reset`. Jika gagal, password lama dikembalikan.',
      security: bearer,
      parameters: [idParam],
      responses: {
        202: dataResponse('Job dijadwalkan', ref('JobAccepted')),
        401: response('Unauthorized'),
        403: response('Forbidden'),
        404: errorBody('Client tidak ditemukan', 'CLIENT_NOT_FOUND', 'Client tidak ditemukan.', 404),
        409: errorBody('Status tidak valid / ada job aktif', 'INVALID_STATE', 'Aksi tidak bisa dilakukan pada status saat ini.', 409),
      },
    },
  },
  '/clients/{id}/jobs': {
    post: {
      tags,
      summary: 'Histori job client',
      description: '**Role:** semua admin',
      security: bearer,
      parameters: [idParam],
      requestBody: listBody({
        type: { type: 'string', enum: ['provision', 'migrate', 'cleanup', 'deprovision', 'rotate_password', 'reset_system_user', 'repair_permissions', 'move_tenant'] },
        status: { type: 'string', enum: ['queued', 'running', 'success', 'failed', 'rolling_back', 'rolled_back', 'rollback_failed'] },
      }, {
        paginated: true,
        example: {
          page: 1, limit: 20, type: 'provision', status: 'failed'
        }
      }),
      responses: {
        200: dataResponse('OK', { type: 'array', items: ref('ProvisioningJob') }, { paginated: true }),
        401: response('Unauthorized'),
        404: errorBody('Client tidak ditemukan', 'CLIENT_NOT_FOUND', 'Client tidak ditemukan.', 404),
      },
    },
  },
  '/clients/{id}/audit-logs': {
    post: {
      tags,
      summary: 'Histori aktivitas client',
      description: '**Role:** semua admin. Semua aksi admin & worker terhadap client ini.',
      security: bearer,
      parameters: [idParam],
      requestBody: listBody({}, { paginated: true }),
      responses: {
        200: dataResponse('OK', { type: 'array', items: ref('AuditLog') }, { paginated: true }),
        401: response('Unauthorized'),
        404: errorBody('Client tidak ditemukan', 'CLIENT_NOT_FOUND', 'Client tidak ditemukan.', 404),
      },
    },
  },
}

module.exports = clientPaths
