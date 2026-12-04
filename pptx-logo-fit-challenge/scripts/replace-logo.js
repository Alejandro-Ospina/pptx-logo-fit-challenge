'use strict'

/**
 * Replaces the logo image inside the template and fits the picture frame to it ("contain"):
 * the new frame keeps the image aspect ratio, is as large as possible inside the template
 * frame and shares its center. Any aspect ratio works without stretching and without
 * touching the template.
 *
 * Usage:
 *   node scripts/replace-logo.js [--logo path/to/logo.png]
 *   npm run replace -- --logo assets/logos/square.png
 *
 * Without --logo each output uses its reference logo from assets/logos.
 *
 * Produces:
 *   output/branded_square.pptx
 *   output/branded_h_rectangle.pptx
 *   output/branded_v_rectangle.pptx
 *
 * Exits with code 1 and writes no output if a logo is not a valid PNG, or if the template
 * does not have exactly one marked <p:pic> with a usable <a:xfrm>.
 */

const fs = require('fs')
const path = require('path')
const JSZip = require('jszip')
const { readPngSize } = require('./pngUtils')

const ROOT = path.join(__dirname, '..')
const TEMPLATE_PATH = path.join(ROOT, 'assets', 'template', 'test_pptx_file.pptx')
const OUTPUT_DIR = path.join(ROOT, 'output')
const SLIDE1 = 'ppt/slides/slide1.xml'
const SLIDE1_RELS = 'ppt/slides/_rels/slide1.xml.rels'
const UNIFIED_LOGO_MARKER = 'd.unifiedLogo'
const EXPECTED_LOGO_PICS = 1
const XFRM_TAG = 'a:xfrm'
const EXIT_FAILURE = 1
const CENTER_DIVISOR = 2
// Keep the ZIP entries identical to the template: JSZip would otherwise add folder entries.
const ZIP_FILE_OPTIONS = { createFolders: false }

const PIC_RE = /<p:pic[\s>][\s\S]*?<\/p:pic>/g
const XFRM_RE = /<a:xfrm\b[^>]*>[\s\S]*?<\/a:xfrm>/
const OFF_RE = /<a:off\b[^>]*>/
const EXT_RE = /<a:ext\b[^>]*>/
const SRC_RECT_RE = /<a:srcRect\b[^>]*?(?:\/>|>\s*<\/a:srcRect>)/g
const INTEGER_RE = /^[+-]?\d+$/

const VARIANTS = [
  { key: 'square', logoFile: 'square.png' },
  { key: 'h_rectangle', logoFile: 'h_rectangle.png' },
  { key: 'v_rectangle', logoFile: 'v_rectangle.png' }
]

function parseArgs(argv) {
  const args = { logo: null, useReferenceLogos: false }
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--logo' && argv[i + 1]) {
      args.logo = path.resolve(argv[++i])
    }
    if (argv[i] === '--use-reference-logos') {
      args.useReferenceLogos = true
    }
  }
  return args
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function readRelationshipTarget(relsXml, relationshipId) {
  const idFirst = new RegExp(
    `<Relationship[^>]*\\bId=["']${escapeRegex(relationshipId)}["'][^>]*\\bTarget=["']([^"']+)["']`,
    'i'
  ).exec(relsXml)
  if (idFirst?.[1]) return idFirst[1]

  const targetFirst = new RegExp(
    `<Relationship[^>]*\\bTarget=["']([^"']+)["'][^>]*\\bId=["']${escapeRegex(relationshipId)}["']`,
    'i'
  ).exec(relsXml)
  return targetFirst?.[1] || null
}

function resolveMediaPath(relTarget) {
  return path.posix.normalize(path.posix.join('ppt/slides', relTarget))
}

// The single <p:pic> carrying the marker, as { xml, index } within the slide.
function findLogoPic(slideXml) {
  const pics = [...slideXml.matchAll(PIC_RE)].filter((match) => match[0].includes(UNIFIED_LOGO_MARKER))
  if (pics.length !== EXPECTED_LOGO_PICS) {
    throw new Error(
      `Expected exactly ${EXPECTED_LOGO_PICS} <p:pic> with marker "${UNIFIED_LOGO_MARKER}" in slide1, found ${pics.length}`
    )
  }
  return { xml: pics[0][0], index: pics[0].index }
}

// --- Frame ---------------------------------------------------------------------------------

function frameError(reason) {
  return new Error(`The logo <p:pic> needs a valid <${XFRM_TAG}>: ${reason}`)
}

// Attribute matcher tolerant to spacing, quote style and attribute order.
const attributeRe = (name) => new RegExp(`(\\s${name}\\s*=\\s*)(["'])(?<value>[^"']*)\\2`)

function readInteger(tag, name) {
  const value = attributeRe(name).exec(tag)?.groups.value
  if (value === undefined || !INTEGER_RE.test(value) || !Number.isSafeInteger(Number(value))) {
    throw frameError(`${name} must be an integer (found ${value === undefined ? 'nothing' : `"${value}"`})`)
  }
  return Number(value)
}

// Only <a:off> and <a:ext cx cy> inside the xfrm: the <a:ext uri> of extLst live elsewhere.
function readFrame(xfrm) {
  const off = OFF_RE.exec(xfrm)?.[0]
  const ext = EXT_RE.exec(xfrm)?.[0]
  if (!off || !ext) throw frameError('<a:off> and <a:ext> are both required')
  const frame = {
    x: readInteger(off, 'x'),
    y: readInteger(off, 'y'),
    cx: readInteger(ext, 'cx'),
    cy: readInteger(ext, 'cy')
  }
  if (frame.cx <= 0 || frame.cy <= 0) throw frameError(`size must be positive (found ${frame.cx} x ${frame.cy})`)
  return frame
}

// Largest frame with the image aspect ratio that fits inside `frame`, centered on it.
function containFrame(frame, image) {
  const widthBound = image.width * frame.cy >= image.height * frame.cx
  const cx = widthBound ? frame.cx : Math.round((frame.cy * image.width) / image.height)
  const cy = widthBound ? Math.round((frame.cx * image.height) / image.width) : frame.cy
  return {
    x: frame.x + Math.floor((frame.cx - cx) / CENTER_DIVISOR),
    y: frame.y + Math.floor((frame.cy - cy) / CENTER_DIVISOR),
    cx,
    cy
  }
}

// Rewrites only the given attribute values, keeping every other attribute of the tag.
function withValues(tag, values) {
  return Object.entries(values).reduce(
    (out, [name, value]) => out.replace(attributeRe(name), (_, head, quote) => `${head}${quote}${value}${quote}`),
    tag
  )
}

function writeFrame(xfrm, frame) {
  return xfrm
    .replace(OFF_RE, (tag) => withValues(tag, { x: frame.x, y: frame.y }))
    .replace(EXT_RE, (tag) => withValues(tag, { cx: frame.cx, cy: frame.cy }))
}

// A leftover <a:srcRect> crops the image and would stretch it again inside the new frame.
function fitPic(picXml, image) {
  const xfrm = XFRM_RE.exec(picXml)?.[0]
  if (!xfrm) throw frameError('it has none')
  const frame = containFrame(readFrame(xfrm), image)
  return picXml.replace(XFRM_RE, () => writeFrame(xfrm, frame)).replace(SRC_RECT_RE, '')
}

// --- Output --------------------------------------------------------------------------------

async function replaceLogo({ templateBuffer, logoBuffer, logoSize }) {
  const zip = await JSZip.loadAsync(templateBuffer)
  const slideEntry = zip.file(SLIDE1)
  const relsEntry = zip.file(SLIDE1_RELS)
  if (!slideEntry || !relsEntry) {
    throw new Error('Template is missing slide1 or its relationships')
  }

  const slideXml = await slideEntry.async('string')
  const relsXml = await relsEntry.async('string')
  const pic = findLogoPic(slideXml)

  const embedMatch = pic.xml.match(/r:embed=["']([^"']+)["']/)
  if (!embedMatch) {
    throw new Error('Logo picture has no r:embed relationship')
  }

  const relTarget = readRelationshipTarget(relsXml, embedMatch[1])
  if (!relTarget) {
    throw new Error(`Relationship ${embedMatch[1]} not found in slide1.rels`)
  }

  // Spliced by position, not with String.replace: a "$" in the slide must stay literal.
  const fittedSlide = slideXml.slice(0, pic.index) + fitPic(pic.xml, logoSize) + slideXml.slice(pic.index + pic.xml.length)
  zip.file(SLIDE1, fittedSlide, ZIP_FILE_OPTIONS)
  zip.file(resolveMediaPath(relTarget), logoBuffer, ZIP_FILE_OPTIONS)

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

function readLogoSize(logoPath, logoBuffer) {
  try {
    return readPngSize(logoBuffer)
  } catch (err) {
    throw new Error(`Invalid logo ${logoPath}: ${err.message}`)
  }
}

async function main() {
  const args = parseArgs(process.argv)

  if (!fs.existsSync(TEMPLATE_PATH)) {
    console.error(`Missing template. Run: npm run setup`)
    console.error(`Expected: ${TEMPLATE_PATH}`)
    process.exit(EXIT_FAILURE)
  }

  const templateBuffer = fs.readFileSync(TEMPLATE_PATH)

  // Build every output before writing any, so an invalid logo or template never leaves a partial set.
  const outputs = []
  for (const variant of VARIANTS) {
    const logoPath = args.useReferenceLogos || !args.logo
      ? path.join(ROOT, 'assets', 'logos', variant.logoFile)
      : args.logo

    if (!fs.existsSync(logoPath)) {
      console.error(`Logo not found: ${logoPath}`)
      process.exit(EXIT_FAILURE)
    }

    const logoBuffer = fs.readFileSync(logoPath)
    const logoSize = readLogoSize(logoPath, logoBuffer)
    outputs.push({
      logoPath,
      outputPath: path.join(OUTPUT_DIR, `branded_${variant.key}.pptx`),
      buffer: await replaceLogo({ templateBuffer, logoBuffer, logoSize })
    })
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true })
  for (const { logoPath, outputPath, buffer } of outputs) {
    fs.writeFileSync(outputPath, buffer)
    console.log(`Wrote ${outputPath} (logo: ${path.basename(logoPath)})`)
  }

  console.log('\nEach logo was fitted inside the template frame keeping its aspect ratio.')
}

main().catch((err) => {
  console.error(err.message)
  process.exit(EXIT_FAILURE)
})
