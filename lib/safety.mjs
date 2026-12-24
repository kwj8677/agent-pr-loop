import { isIPv4 } from 'node:net'

const phone = /(?<![\w.])\+?\d(?:[ ()-]{0,3}\d){9,14}(?![\w.])/g
const opaque = /(?<![\w/+.\-])[\w+/-]{32,}={0,2}(?![\w/+.\-])/g
const rules = [
  /-{5}BEGIN [A-Z0-9 ]*PRIVATE KEY-{5}/g,
  /(?:gh[pousr]|github_pat)_[\w-]{12,}/g,
  /\bsk-[\w-]{16,}/g,
  /xox[baprs]-[\w-]{8,}/g,
  /(?:AKIA|ASIA)[A-Z0-9]{16}/g,
  /AIza[\w-]{30,}/g,
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g,
  /\bBearer\s+["']?[\w~+./=-]{6,}/gi,
  /(?<![\w-])[\w-]*(?:TOKEN|SECRET|PASSWORD|API_KEY)["']?\s*[:=](?!\s*["']?(?:process\.env\b|\$|import\.meta\.env\b))\s*["']?[^\s"',;}]+/gi,
  /[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,
  phone,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  opaque,
]

export function redact(input) {
  return rules.reduce(
    (value, rule) =>
      value.replace(rule, (match, index, source) => {
        if (rule === phone && /^[a-f0-9]{40}\b/i.test(source.slice(index, index + 41))) return match
        if (isIPv4(match)) return match === '127.0.0.1' ? match : '[masked]'
        if (rule === opaque) {
          if (
            /^[a-f\d]{40}$/i.test(match) ||
            /^sha256:[a-f\d]{64}$/i.test(source.slice(index - 7, index + match.length))
          )
            return match
          if (/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(match)) return match
          if (/^(?:\.?\.?\/|[\w-]+\/)[\w./-]+\.\w+$/.test(match)) return match
        }
        return '[masked]'
      }),
    input,
  )
}

export const sensitive = (input) => redact(input) !== input

export function distribute(diff, limit) {
  const files = diff
    .split(/^(?=diff --git )/m)
    .filter(Boolean)
    .map(redact)
  let left = limit
  let count = files.length
  const parts = files.map(() => '')
  for (const { file, i } of files
    .map((file, i) => ({ file, i }))
    .sort((a, b) => a.file.length - b.file.length)) {
    if (!left) break
    parts[i] = file.slice(0, Math.floor(left / count))
    left -= parts[i].length
    count--
  }
  return parts.join('')
}

export function forbidden(path) {
  return (
    !/^[\w./-]+$/.test(path) ||
    path.split('/').some((s) => !s || s === '.' || s === '..' || s.startsWith('-')) ||
    /(^|\/)(\.github|\.git|\.env[^/]*|.*(?:lock(?:b|file)?(?:\..*)?|secret.*|credential.*|\.pem|\.key|\.p12|\.pfx)|.*\.lock\..*|.*\.keystore|.*\.jks|.*\.crt|.*\.cer|.*\.der|.*\.asc|.*\.gpg|.*\.kubeconfig|.*\.tfstate|.*\.bicep|infrastructure|terraform|infra|argocd|ops|id_rsa|id_ed25519|\.npmrc|\.netrc|deploy[^/]*|k8s|kubernetes|helm|charts|manifests?|dockerfile.*|compose.*|.*\.(?:ya?ml|tf|tfvars)|package\.json|go\.sum|npm-shrinkwrap\.json)(\/|$)/i.test(
      path,
    )
  )
}

export function validate(edits, sources, limits) {
  if (!Array.isArray(edits) || !edits.length || edits.length > limits.files) throw Error('file budget')
  const seen = new Set()
  for (const { path, content } of edits) {
    if (typeof path !== 'string' || forbidden(path) || seen.has(path) || !Object.hasOwn(sources, path))
      throw Error('unsafe path')
    seen.add(path)
    if (
      typeof content !== 'string' ||
      !content.trim() ||
      content === sources[path] ||
      content.includes('\0') ||
      Buffer.byteLength(content) > limits.bytes ||
      sensitive(content) ||
      Buffer.byteLength(sources[path]) > limits.bytes
    )
      throw Error('unsafe content')
  }
}
