const {
  ref, response, param, dataResponse, jsonBody, bearer,
} = require('../helpers')

const tag = ['Services']

module.exports = {
  '/services': {
    get: {
      tags: tag,
      summary: 'List registered api-kind-saas services',
      security: bearer,
      responses: {
        200: dataResponse('Daftar service', { type: 'array', items: ref('Service') }, { paginated: true }),
        401: response('Unauthorized'),
      },
    },
    post: {
      tags: tag,
      summary: 'Register new api-kind-saas service (superadmin)',
      security: bearer,
      requestBody: jsonBody('ServiceCreateRequest'),
      responses: {
        201: dataResponse('Service dibuat', ref('Service')),
        401: response('Unauthorized'),
        409: response('Conflict'),
      },
    },
  },
  '/services/{id}': {
    get: {
      tags: tag,
      summary: 'Detail service',
      security: bearer,
      parameters: [param('Id')],
      responses: { 200: dataResponse('Detail service', ref('Service')), 404: response('NotFound') },
    },
    patch: {
      tags: tag,
      summary: 'Update service (superadmin)',
      security: bearer,
      parameters: [param('Id')],
      requestBody: jsonBody('ServiceCreateRequest'),
      responses: { 200: dataResponse('Service diubah', ref('Service')), 404: response('NotFound') },
    },
    delete: {
      tags: tag,
      summary: 'Delete service (superadmin)',
      security: bearer,
      parameters: [param('Id')],
      responses: { 200: dataResponse('Service dihapus', { type: 'object' }), 409: response('Conflict') },
    },
  },
  '/services/{id}/test-connection': {
    post: {
      tags: tag,
      summary: 'Test koneksi ke /internal/migrations/status milik api-kind-saas',
      security: bearer,
      parameters: [param('Id')],
      responses: { 200: dataResponse('Hasil test koneksi', { type: 'object' }) },
    },
  },
  '/services/{id}/tenants': {
    get: {
      tags: tag,
      summary: 'List tenant DB milik service ini',
      security: bearer,
      parameters: [param('Id')],
      responses: { 200: dataResponse('Daftar tenant DB', { type: 'array', items: { type: 'object' } }, { paginated: true }) },
    },
  },
}
