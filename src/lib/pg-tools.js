/**
 * pg_dump / pg_restore untuk backup dan pindah server tenant (HANYA dipakai proses saas-worker).
 * Versi tool harus >= versi server Postgres sumber (Dockerfile: postgresql16-client).
 */
const fs = require('fs/promises')
const { spawn } = require('child_process')
const config = require('../config')
const { permanent } = require('./errors')

/** Jalankan tool; resolve stdout, reject permanent(code) dengan stderr bila exit != 0 */
const run = (bin, args, { password, code }) => new Promise((resolve, reject) => {
  const child = spawn(bin, args, { env: { ...process.env, PGPASSWORD: password } })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (d) => { stdout += d })
  child.stderr.on('data', (d) => { stderr += d })
  child.on('error', (err) => reject(permanent(`${bin} tidak bisa dijalankan: ${err.message}`, { code })))
  child.on('close', (exit) => (exit === 0
    ? resolve(stdout)
    : reject(permanent(`${bin} gagal (exit ${exit})`, { code, detail: { stderr: stderr.slice(-4000) } }))))
})

const conn = (host, port, user, database) => ['-h', host, '-p', String(port), '-U', user, '-d', database]

/** Dump format custom (-Fc). File setengah jadi dihapus bila gagal. @returns {Promise<number>} ukuran byte */
const dump = async ({
  host, port, user, password, database, file,
}) => {
  try {
    await run(config.worker.pgDumpPath, ['-Fc', ...conn(host, port, user, database), '-f', file], { password, code: 'BACKUP_FAILED' })
  } catch (err) {
    await fs.rm(file, { force: true })
    throw err
  }
  return (await fs.stat(file)).size
}

// Entri yang tidak perlu dipulihkan: schema public sudah ada di database baru dan dimiliki role owner tenant
// (COMMENT ON SCHEMA public hanya boleh oleh pemilik lama -> akan gagal tanpa superuser)
const SKIP_ENTRY = /^\d+; \d+ \d+ (SCHEMA - public|COMMENT - SCHEMA public) /

/**
 * Pulihkan dump ke database kosong sebagai role owner tenant:
 *  --no-owner --no-privileges : semua objek otomatis milik role yang login (owner tenant), hak akses diatur grant_privileges
 *  --single-transaction       : gagal di tengah -> tidak ada yang tertinggal, aman diulang
 */
const restore = async ({
  host, port, user, password, database, file,
}) => {
  const list = await run(config.worker.pgRestorePath, ['-l', file], { password, code: 'RESTORE_FAILED' })
  const listFile = `${file}.list`
  await fs.writeFile(listFile, list.split('\n').filter((line) => !SKIP_ENTRY.test(line)).join('\n'))
  try {
    await run(config.worker.pgRestorePath, [
      '--no-owner', '--no-privileges', '--single-transaction', '-L', listFile, ...conn(host, port, user, database), file,
    ], { password, code: 'RESTORE_FAILED' })
  } finally {
    await fs.rm(listFile, { force: true })
  }
}

module.exports = { dump, restore, SKIP_ENTRY }
