'use strict'

/**
 * Casos de la sección 7 de SPEC.md. El CLI se usa como caja negra: cada caso trabaja en una
 * copia temporal del reto y nunca escribe en el output/ ni en los assets/ reales.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const JSZip = require('jszip')
const { createSolidPng } = require('../scripts/pngUtils')

// --- Rutas y nombres ---------------------------------------------------------------------

const CHALLENGE_ROOT = path.join(__dirname, '..')
const ASSETS_DIR = 'assets'
const COPIED_ENTRIES = ['package.json', 'scripts', ASSETS_DIR]
const NODE_MODULES_DIR = 'node_modules'
const TEMPLATE_RELATIVE = path.join(ASSETS_DIR, 'template', 'test_pptx_file.pptx')
const LOGOS_RELATIVE = path.join(ASSETS_DIR, 'logos')
const OUTPUT_DIR = 'output'
const REPLACE_SCRIPT = path.join('scripts', 'replace-logo.js')
const LOGO_FILE_NAME = 'logo-under-test.png'
const LOGO_EXTENSION = '.png'
const OUTPUT_EXTENSION = '.pptx'
const OUTPUT_PREFIX = 'branded_'

const SLIDES_DIR = 'ppt/slides'
const SLIDE1 = `${SLIDES_DIR}/slide1.xml`
const SLIDE1_RELS = `${SLIDES_DIR}/_rels/slide1.xml.rels`
const LOGO_MARKER = 'd.unifiedLogo'
const XFRM_TAG = 'a:xfrm'

// --- Constantes numéricas ----------------------------------------------------------------

const EXIT_OK = 0
const EMU_TOLERANCE = 1 // SPEC 3: redondeo permitido, en EMU
const CENTER_DIVISOR = 2
const EMU_PER_INCH = 914400
const PIXELS_PER_INCH = 96
const EMU_PER_PIXEL = EMU_PER_INCH / PIXELS_PER_INCH
const ZERO_SIZE = 0
const NEGATIVE_SIZE = -EMU_PER_PIXEL
const FRACTIONAL_EMU = '1000.5'
const INDEX_NOT_FOUND = -1

const PNG_SIGNATURE_SIZE = 8
const PNG_CHUNK_LENGTH_SIZE = 4
const PNG_CHUNK_TYPE_SIZE = 4
const UINT32_SIZE = 4
const IHDR_TYPE_OFFSET = PNG_SIGNATURE_SIZE + PNG_CHUNK_LENGTH_SIZE
const IHDR_WIDTH_OFFSET = IHDR_TYPE_OFFSET + PNG_CHUNK_TYPE_SIZE
const IHDR_HEIGHT_OFFSET = IHDR_WIDTH_OFFSET + UINT32_SIZE
const IEND_TYPE = 'IEND'
const NOT_IHDR_TYPE = 'IDAT'

// --- Fixtures ----------------------------------------------------------------------------

const BLACK = { r: 0, g: 0, b: 0 }
const VALID_LOGO = { width: 40, height: 20 }
const WIDE_LOGO = { width: 800, height: 100 }
const SAME_RATIO_LOGO = { width: 60, height: 20 }
const NOT_A_PNG = Buffer.from('this is plain text, not a PNG image')
const XFRM_ROTATION = '1200000'
const INHERITED_CROP = '<a:srcRect l="10000" r="10000"/>'

const PIC_RE = /<p:pic[\s>][\s\S]*?<\/p:pic>/g
const XFRM_RE = /<a:xfrm\b[\s\S]*?<\/a:xfrm>/
const XFRM_OPEN_RE = /<a:xfrm\b[^>]*>/
const OFF_RE = /<a:off\b[^>]*>/
const EXT_RE = /<a:ext\b[^>]*>/
const EXT_URI_RE = /<a:ext\s[^>]*\buri="[^"]*"/g
const FRAME_VALUE_RE = /\b(x|y|cx|cy)="-?\d+"/g
const SRC_RECT_RE = /<a:srcRect\b/
const ROTATION_RE = new RegExp(`\\brot="${XFRM_ROTATION}"`)

// --- Proyecto temporal y ejecución del CLI -----------------------------------------------

function createProject(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pptx-logo-fit-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const entry of COPIED_ENTRIES) {
    fs.cpSync(path.join(CHALLENGE_ROOT, entry), path.join(dir, entry), { recursive: true, preserveTimestamps: true })
  }
  fs.symlinkSync(path.join(CHALLENGE_ROOT, NODE_MODULES_DIR), path.join(dir, NODE_MODULES_DIR), 'dir')
  return {
    dir,
    assets: path.join(dir, ASSETS_DIR),
    template: path.join(dir, TEMPLATE_RELATIVE),
    logos: path.join(dir, LOGOS_RELATIVE),
    output: path.join(dir, OUTPUT_DIR)
  }
}

function run(project, command, args) {
  const result = spawnSync(command, args, { cwd: project.dir, encoding: 'utf8' })
  if (result.error) throw result.error
  return result
}

const runReplace = (project, args = []) => run(project, process.execPath, [REPLACE_SCRIPT, ...args])
const runSetup = (project) => run(project, 'npm', ['run', 'setup'])

function listOutputs(project) {
  if (!fs.existsSync(project.output)) return []
  return fs.readdirSync(project.output).filter((name) => name.endsWith(OUTPUT_EXTENSION)).sort()
}

const clearOutputs = (project) => fs.rmSync(project.output, { recursive: true, force: true })

function writeLogo(project, bytes) {
  const logoPath = path.join(project.dir, LOGO_FILE_NAME)
  fs.writeFileSync(logoPath, bytes)
  return logoPath
}

const solidPng = (size) => createSolidPng({ ...size, ...BLACK })

// --- PNG ---------------------------------------------------------------------------------

const pngSize = (png) => ({
  width: png.readUInt32BE(IHDR_WIDTH_OFFSET),
  height: png.readUInt32BE(IHDR_HEIGHT_OFFSET)
})

function referenceLogos(project) {
  return fs.readdirSync(project.logos).filter((file) => file.endsWith(LOGO_EXTENSION)).sort().map((file) => {
    const bytes = fs.readFileSync(path.join(project.logos, file))
    return { file, key: path.basename(file, LOGO_EXTENSION), bytes, size: pngSize(bytes) }
  })
}

// --- ZIP y XML ---------------------------------------------------------------------------

const loadZip = async (file) => JSZip.loadAsync(fs.readFileSync(file))
const slideXml = (zip) => zip.file(SLIDE1).async('string')
const entryBytes = (zip, name) => zip.file(name).async('nodebuffer')

const logoPic = (xml) => xml.match(PIC_RE).find((pic) => pic.includes(LOGO_MARKER))
const editLogoPic = (xml, edit) => {
  const pic = logoPic(xml)
  return xml.replace(pic, () => edit(pic))
}
const setXfrm = (xml, xfrm) => editLogoPic(xml, (pic) => pic.replace(XFRM_RE, () => xfrm))
const maskFrame = (xml) => editLogoPic(xml, (pic) => pic.replace(XFRM_RE, (xfrm) => xfrm.replace(FRAME_VALUE_RE, '$1=""')))

const attrValue = (tag, name) => Number(new RegExp(`\\b${name}="(-?\\d+)"`).exec(tag)[1])

function readFrame(xml) {
  const xfrm = XFRM_RE.exec(logoPic(xml))[0]
  const off = OFF_RE.exec(xfrm)[0]
  const ext = EXT_RE.exec(xfrm)[0]
  return { x: attrValue(off, 'x'), y: attrValue(off, 'y'), cx: attrValue(ext, 'cx'), cy: attrValue(ext, 'cy') }
}

const plainXfrm = ({ x, y, cx, cy }) =>
  `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`

const messyXfrm = ({ x, y, cx, cy }) => `<a:xfrm
    rot="${XFRM_ROTATION}">
  <a:off
      y="${y}"
      x="${x}"/>
  <a:ext
      cy="${cy}"
      cx="${cx}"/>
</a:xfrm>`

const templateFrame = async (project) => readFrame(await slideXml(await loadZip(project.template)))
const extUris = (xml) => xml.match(EXT_URI_RE) || []

async function logoMediaPath(zip) {
  const embedId = /r:embed="([^"]+)"/.exec(logoPic(await slideXml(zip)))[1]
  const rels = await zip.file(SLIDE1_RELS).async('string')
  const relationship = rels.match(/<Relationship\b[^>]*>/g).find((tag) => tag.includes(`Id="${embedId}"`))
  return path.posix.join(SLIDES_DIR, /Target="([^"]+)"/.exec(relationship)[1])
}

async function editTemplateSlide(project, edit) {
  const zip = await loadZip(project.template)
  const before = await slideXml(zip)
  const after = edit(before)
  assert.notEqual(after, before, 'la edición no cambió slide1.xml de la plantilla: el caso no probaría nada')
  zip.file(SLIDE1, after, { createFolders: false })
  fs.writeFileSync(project.template, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
}

// --- Aserciones compartidas --------------------------------------------------------------

const near = (actual, expected) => Math.abs(actual - expected) <= EMU_TOLERANCE
const center = (start, size) => start + size / CENTER_DIVISOR
const describeFrame = ({ x, y, cx, cy }) => `pos (${x}, ${y}) tamaño ${cx} x ${cy}`

function assertContain(original, frame, image, label) {
  const context = `${label}: marco original ${describeFrame(original)}; marco nuevo ${describeFrame(frame)}; imagen ${image.width} x ${image.height} px`
  const widthBound = near(frame.cx, original.cx)
  const ratioHolds = widthBound
    ? near(frame.cy, (frame.cx * image.height) / image.width)
    : near(frame.cx, (frame.cy * image.width) / image.height)
  assert.ok(ratioHolds, `C1: W'/H' no es la proporción de la imagen. ${context}`)
  assert.ok(widthBound || near(frame.cy, original.cy), `C2: ni W' = W ni H' = H, el logo no ocupa el máximo. ${context}`)
  const inside = frame.x >= original.x - EMU_TOLERANCE &&
    frame.y >= original.y - EMU_TOLERANCE &&
    frame.x + frame.cx <= original.x + original.cx + EMU_TOLERANCE &&
    frame.y + frame.cy <= original.y + original.cy + EMU_TOLERANCE
  assert.ok(inside, `C3: el marco nuevo no queda dentro del original. ${context}`)
  const centered = near(center(frame.x, frame.cx), center(original.x, original.cx)) &&
    near(center(frame.y, frame.cy), center(original.y, original.cy))
  assert.ok(centered, `C4: los marcos no comparten centro. ${context}`)
}

async function replaceOk(project, args = []) {
  const result = runReplace(project, args)
  assert.equal(result.status, EXIT_OK, `replace-logo.js debía terminar en ${EXIT_OK} y terminó en ${result.status}: ${result.stderr}`)
  const outputs = new Map()
  for (const name of listOutputs(project)) outputs.set(name, await loadZip(path.join(project.output, name)))
  assert.equal(outputs.size, referenceLogos(project).length, `debía escribir una salida por logo de referencia; escribió: ${[...outputs.keys()]}`)
  return outputs
}

async function assertReferenceLogosContained(project, original) {
  const outputs = await replaceOk(project)
  for (const logo of referenceLogos(project)) {
    const output = outputs.get(`${OUTPUT_PREFIX}${logo.key}${OUTPUT_EXTENSION}`)
    assert.ok(output, `falta la salida de ${logo.key}`)
    assertContain(original, readFrame(await slideXml(output)), logo.size, logo.key)
  }
  return outputs
}

/**
 * Sección 5 completa. Primero ejecuta un control con la entrada válida, para que solo el defecto
 * introducido pueda explicar el rechazo; luego aplica el defecto y exige código distinto de 0,
 * el motivo en stderr y ningún .pptx.
 */
async function assertRejects(t, { id, badLogo, badSlide, expectedStderr }) {
  const project = createProject(t)
  const args = ['--logo', writeLogo(project, solidPng(VALID_LOGO))]
  await replaceOk(project, args)
  clearOutputs(project)

  if (badLogo) writeLogo(project, badLogo)
  if (badSlide) await editTemplateSlide(project, badSlide)

  const result = runReplace(project, args)
  const written = listOutputs(project)
  assert.ok(
    result.status !== null && result.status !== EXIT_OK,
    `${id}: debía terminar con código distinto de ${EXIT_OK} y terminó en ${result.status}; escribió: ${written}`
  )
  assert.ok(result.stderr.includes(expectedStderr), `${id}: stderr debía contener "${expectedStderr}" y fue: ${result.stderr}`)
  assert.deepEqual(written, [], `${id}: no debía escribir ningún ${OUTPUT_EXTENSION}`)
}

// --- Positivos ---------------------------------------------------------------------------

test('P-01 los tres logos de referencia cumplen C1-C4', async (t) => {
  const project = createProject(t)
  await assertReferenceLogosContained(project, await templateFrame(project))
})

test('P-02 --logo más ancho que el marco: C1-C4, ancho completo y el mismo marco en las tres salidas', async (t) => {
  const project = createProject(t)
  const original = await templateFrame(project)
  assert.ok(WIDE_LOGO.width * original.cy > WIDE_LOGO.height * original.cx, 'precondición: el logo del caso debe ser más ancho que el marco')

  const outputs = await replaceOk(project, ['--logo', writeLogo(project, solidPng(WIDE_LOGO))])
  const frames = []
  for (const [name, zip] of outputs) {
    const frame = readFrame(await slideXml(zip))
    assertContain(original, frame, WIDE_LOGO, name)
    assert.ok(near(frame.cx, original.cx), `${name}: W' debía ser W (${original.cx}) y es ${frame.cx}`)
    frames.push(frame)
  }
  for (const frame of frames) assert.deepEqual(frame, frames.at(0), 'las tres salidas deben tener el mismo marco')
})

test('P-03 logo con la misma proporción que el marco: el marco no cambia', async (t) => {
  const project = createProject(t)
  const original = await templateFrame(project)
  const exact = {
    ...original,
    cx: SAME_RATIO_LOGO.width * EMU_PER_PIXEL,
    cy: SAME_RATIO_LOGO.height * EMU_PER_PIXEL
  }
  await editTemplateSlide(project, (xml) => setXfrm(xml, plainXfrm(exact)))

  const outputs = await replaceOk(project, ['--logo', writeLogo(project, solidPng(SAME_RATIO_LOGO))])
  for (const [name, zip] of outputs) {
    assert.deepEqual(readFrame(await slideXml(zip)), exact, `${name}: el marco no debía cambiar`)
  }
})

test('P-04 <a:xfrm> con rot, saltos de línea y atributos en orden inverso: C1-C4 y O4', async (t) => {
  const project = createProject(t)
  const original = await templateFrame(project)
  await editTemplateSlide(project, (xml) => setXfrm(xml, messyXfrm(original)))

  const outputs = await assertReferenceLogosContained(project, original)
  for (const [name, zip] of outputs) {
    const opening = XFRM_OPEN_RE.exec(logoPic(await slideXml(zip)))[0]
    assert.match(opening, ROTATION_RE, `O4 ${name}: se perdió rot="${XFRM_ROTATION}" en ${opening}`)
  }
})

test('P-05 plantilla con <a:srcRect> en el logo: el <a:srcRect> desaparece y se cumplen C1-C4', async (t) => {
  const project = createProject(t)
  await editTemplateSlide(project, (xml) => editLogoPic(xml, (pic) => pic.replace('<a:stretch>', () => `${INHERITED_CROP}<a:stretch>`)))

  const outputs = await assertReferenceLogosContained(project, await templateFrame(project))
  for (const [name, zip] of outputs) {
    assert.doesNotMatch(logoPic(await slideXml(zip)), SRC_RECT_RE, `O2 ${name}: el <a:srcRect> heredado sigue en el logo y vuelve a deformarlo`)
  }
})

test('P-06 O1: las salidas tienen las mismas entradas ZIP que la plantilla, sin carpetas añadidas', async (t) => {
  const project = createProject(t)
  const expected = Object.keys((await loadZip(project.template)).files).sort()
  for (const [name, zip] of await replaceOk(project)) {
    const actual = Object.keys(zip.files).sort()
    const added = actual.filter((entry) => !expected.includes(entry))
    const missing = expected.filter((entry) => !actual.includes(entry))
    assert.deepEqual(actual, expected, `O1 ${name}: entradas añadidas ${JSON.stringify(added)}; ausentes ${JSON.stringify(missing)}`)
  }
})

test('P-07 O2 y O3: solo cambian slide1.xml (el marco del logo) y la imagen', async (t) => {
  const project = createProject(t)
  const template = await loadZip(project.template)
  const templateSlide = await slideXml(template)
  const mediaPath = await logoMediaPath(template)

  for (const [name, zip] of await replaceOk(project)) {
    for (const { name: entry } of template.file(/./)) {
      if (entry === SLIDE1 || entry === mediaPath) continue
      assert.ok(zip.file(entry), `O2 ${name}: falta ${entry}`)
      assert.ok((await entryBytes(zip, entry)).equals(await entryBytes(template, entry)), `O2 ${name}: ${entry} cambió`)
    }
    const slide = await slideXml(zip)
    assert.deepEqual(extUris(slide), extUris(templateSlide), `O3 ${name}: cambió algún <a:ext uri="...">`)
    assert.equal(maskFrame(slide), maskFrame(templateSlide), `O2 ${name}: slide1.xml cambió algo más que x, y, cx y cy del logo`)
  }
})

test('P-08 O5: la imagen incrustada es idéntica al logo de entrada', async (t) => {
  const project = createProject(t)
  const mediaPath = await logoMediaPath(await loadZip(project.template))
  const outputs = await replaceOk(project)
  for (const logo of referenceLogos(project)) {
    const name = `${OUTPUT_PREFIX}${logo.key}${OUTPUT_EXTENSION}`
    const embedded = await entryBytes(outputs.get(name), mediaPath)
    assert.ok(embedded.equals(logo.bytes), `O5 ${name}: la imagen incrustada no es idéntica a ${logo.file}`)
  }
})

// --- Fallos esperados --------------------------------------------------------------------

test('F-01 logo con texto en lugar de un PNG', (t) =>
  assertRejects(t, { id: 'F-01', badLogo: NOT_A_PNG, expectedStderr: LOGO_FILE_NAME }))

test('F-02 logo vacío', (t) =>
  assertRejects(t, { id: 'F-02', badLogo: Buffer.alloc(ZERO_SIZE), expectedStderr: LOGO_FILE_NAME }))

test('F-03 PNG cortado dentro de la cabecera y justo antes de IEND', async (t) => {
  const png = solidPng(VALID_LOGO)
  const iendType = png.lastIndexOf(IEND_TYPE)
  assert.notEqual(iendType, INDEX_NOT_FOUND, 'precondición: el PNG de partida debe tener IEND')
  const cuts = {
    'dentro de la cabecera': png.subarray(0, IHDR_HEIGHT_OFFSET),
    'justo antes de IEND': png.subarray(0, iendType - PNG_CHUNK_LENGTH_SIZE)
  }
  for (const [where, badLogo] of Object.entries(cuts)) {
    await assertRejects(t, { id: `F-03 (${where})`, badLogo, expectedStderr: LOGO_FILE_NAME })
  }
})

test('F-04 PNG con ancho 0 y con alto 0', async (t) => {
  const cases = {
    'ancho 0': { ...VALID_LOGO, width: ZERO_SIZE },
    'alto 0': { ...VALID_LOGO, height: ZERO_SIZE }
  }
  for (const [what, size] of Object.entries(cases)) {
    await assertRejects(t, { id: `F-04 (${what})`, badLogo: solidPng(size), expectedStderr: LOGO_FILE_NAME })
  }
})

test('F-05 firma PNG correcta pero el primer bloque no es IHDR', (t) => {
  const badLogo = Buffer.from(solidPng(VALID_LOGO))
  badLogo.write(NOT_IHDR_TYPE, IHDR_TYPE_OFFSET)
  assert.notDeepEqual(badLogo, solidPng(VALID_LOGO), 'precondición: el PNG debía quedar alterado')
  return assertRejects(t, { id: 'F-05', badLogo, expectedStderr: LOGO_FILE_NAME })
})

test('F-06 plantilla sin marcador', (t) =>
  assertRejects(t, {
    id: 'F-06',
    badSlide: (xml) => xml.replaceAll(LOGO_MARKER, ''),
    expectedStderr: LOGO_MARKER
  }))

test('F-07 plantilla con dos <p:pic> marcados', (t) =>
  assertRejects(t, {
    id: 'F-07',
    badSlide: (xml) => editLogoPic(xml, (pic) => pic + pic),
    expectedStderr: LOGO_MARKER
  }))

test('F-08 logo sin <a:xfrm>, o con él pero sin <a:off> o sin <a:ext>', async (t) => {
  const cases = {
    'sin <a:xfrm>': () => '',
    'sin <a:off>': (frame) => plainXfrm(frame).replace(OFF_RE, ''),
    'sin <a:ext>': (frame) => plainXfrm(frame).replace(EXT_RE, '')
  }
  for (const [what, xfrmFor] of Object.entries(cases)) {
    await assertRejects(t, {
      id: `F-08 (${what})`,
      badSlide: (xml) => setXfrm(xml, xfrmFor(readFrame(xml))),
      expectedStderr: XFRM_TAG
    })
  }
})

test('F-09 marco con tamaño 0 o negativo, o con posición o tamaño no enteros', async (t) => {
  const cases = {
    'cx 0': { cx: ZERO_SIZE },
    'cy 0': { cy: ZERO_SIZE },
    'cx negativo': { cx: NEGATIVE_SIZE },
    'cy negativo': { cy: NEGATIVE_SIZE },
    'x no entero': { x: FRACTIONAL_EMU },
    'y no entero': { y: FRACTIONAL_EMU },
    'cx no entero': { cx: FRACTIONAL_EMU },
    'cy no entero': { cy: FRACTIONAL_EMU }
  }
  for (const [what, override] of Object.entries(cases)) {
    await assertRejects(t, {
      id: `F-09 (${what})`,
      badSlide: (xml) => setXfrm(xml, plainXfrm({ ...readFrame(xml), ...override })),
      expectedStderr: XFRM_TAG
    })
  }
})

// --- Setup -------------------------------------------------------------------------------

function snapshot(dir) {
  const files = new Map()
  for (const relative of fs.readdirSync(dir, { recursive: true })) {
    const full = path.join(dir, relative)
    const stat = fs.statSync(full)
    if (stat.isFile()) files.set(relative, { bytes: fs.readFileSync(full), mtimeMs: stat.mtimeMs })
  }
  return files
}

function changedFiles(before, after) {
  return [...new Set([...before.keys(), ...after.keys()])].filter((name) => {
    const [old, current] = [before.get(name), after.get(name)]
    return !old || !current || old.mtimeMs !== current.mtimeMs || !old.bytes.equals(current.bytes)
  }).sort()
}

function setupOk(project) {
  const result = runSetup(project)
  assert.equal(result.status, EXIT_OK, `npm run setup debía terminar en ${EXIT_OK} y terminó en ${result.status}: ${result.stderr}`)
}

test('S-01 setup con plantilla y logos presentes: código 0 y ningún archivo cambia', (t) => {
  const project = createProject(t)
  const before = snapshot(project.assets)
  setupOk(project)
  assert.deepEqual(changedFiles(before, snapshot(project.assets)), [], 'setup modificó archivos que ya existían')
})

test('S-02 setup con un logo ausente: crea solo ese', (t) => {
  const project = createProject(t)
  const [missing] = referenceLogos(project)
  const missingPath = path.join(project.logos, missing.file)
  fs.rmSync(missingPath)
  const before = snapshot(project.assets)

  setupOk(project)

  assert.deepEqual(changedFiles(before, snapshot(project.assets)), [path.relative(project.assets, missingPath)], 'setup debía crear solo el logo ausente')
  const { width, height } = pngSize(fs.readFileSync(missingPath))
  assert.ok(width > ZERO_SIZE && height > ZERO_SIZE, `${missing.file} se creó sin dimensiones válidas (${width} x ${height})`)
})

test('S-03 setup con la plantilla ausente: la crea, los logos no cambian y replace cumple C1-C4', async (t) => {
  const project = createProject(t)
  fs.rmSync(project.template)
  const before = snapshot(project.assets)

  setupOk(project)

  assert.deepEqual(changedFiles(before, snapshot(project.assets)), [path.relative(project.assets, project.template)], 'setup debía crear solo la plantilla')
  await assertReferenceLogosContained(project, await templateFrame(project))
})
