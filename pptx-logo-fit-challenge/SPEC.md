# Spec: ajuste del logo sin deformación

Estado: aprobada.

## 1. Problema

`replace-logo.js` cambia la imagen del logo, pero no su marco. PowerPoint estira la imagen hasta llenarlo y los tres logos salen deformados. Además, `npm run setup` no existe, aunque el README lo pide.

## 2. Alcance

| Archivo | Cambio |
|---|---|
| `scripts/replace-logo.js` | Calcular y aplicar el marco; validar el logo y la plantilla |
| `scripts/pngUtils.js` | `readPngSize(buffer)`: valida el PNG y devuelve `{ width, height }` |
| `scripts/generate-reference-logos.js`, `scripts/create-minimal-template.js` | No sobrescribir lo que ya existe |
| `package.json` | Scripts `setup` y `test` |
| `test/replace-logo.test.js` | Casos de la sección 7 |
| `SOLUTION.md` | Enfoque, alternativa de tres slots, verificación y mejoras de post-entrega |

**Fuera de alcance:** cambiar la plantilla o los logos versionados, `README.md` y `REVIEWER.md`; formatos distintos de PNG; logos dentro de un grupo; `--logo` sin valor; añadir un tema a la plantilla que crea el generador.

**Números mágicos:** en el código que se escribe o modifica, todo número con significado propio lleva nombre (constante o propiedad). Las constantes antiguas que no se tocan quedan para post-entrega. Se exceptúan 0 y 1 como índice o incremento, y los valores escritos dentro de un literal XML.

## 3. Cálculo del marco (contain)

Marco original: posición `(X, Y)` y tamaño `W × H`, en EMU. Imagen: `w × h`, en píxeles.

```text
si w·H ≥ h·W:   W' = W                H' = round(W·h / w)
si no:          H' = H                W' = round(H·w / h)

X' = X + floor((W − W') / 2)
Y' = Y + floor((H − H') / 2)
```

Los tests comprueban estas propiedades, con una tolerancia de 1 EMU por redondeo:

- **C1.** `W'/H'` es la proporción de la imagen.
- **C2.** `W' = W` o `H' = H`: el logo ocupa el máximo posible.
- **C3.** El marco nuevo queda dentro del original.
- **C4.** Ambos marcos comparten centro.

## 4. Invariantes OOXML

- **O1.** La salida tiene las mismas entradas ZIP que la plantilla, sin carpetas añadidas (`createFolders: false` en JSZip).
- **O2.** Solo cambian `slide1.xml` y la imagen del logo. En `slide1.xml` solo cambian `x`, `y`, `cx` y `cy` del `<a:xfrm>` del logo, y desaparece su `<a:srcRect>` si lo había: un recorte heredado vuelve a deformar el logo.
- **O3.** Los `<a:ext uri="...">` de `extLst` no se tocan. Aparecen antes que el `<a:ext cx cy>` del marco.
- **O4.** Se conservan los demás atributos de `<a:xfrm>`, como `rot`. La lectura no depende de espacios, saltos de línea ni orden de atributos.
- **O5.** La imagen incrustada es idéntica, byte a byte, al logo de entrada.

El XML modificado se inserta de forma literal: `String.replace` con un texto de reemplazo interpretaría los `$` de la plantilla.

## 5. Errores

Ante cualquiera de estas condiciones, el script termina con un código distinto de 0, escribe el motivo en stderr y no escribe esa salida.

| Condición | stderr contiene |
|---|---|
| El logo no empieza por la firma PNG seguida de `IHDR`, no tiene `IEND`, o su ancho o alto es 0 | El nombre del archivo del logo |
| No hay exactamente un `<p:pic>` con el marcador | `d.unifiedLogo` |
| El `<p:pic>` del logo no tiene `<a:xfrm>` con posición y tamaño enteros, o su tamaño no es positivo | `a:xfrm` |

## 6. `npm run setup`

Se recupera el comando original:

```text
node scripts/generate-reference-logos.js && node scripts/create-minimal-template.js
```

Cada generador omite los archivos que ya existen y crea solo los que faltan. Termina en 0 en ambos casos.

La plantilla generada no tiene tema, y es probable que PowerPoint pida repararla. Solo se usa si falta la plantilla versionada; añadir el tema queda para post-entrega.

## 7. Casos de prueba

### Interfaz de los tests

Los tests usan el CLI como caja negra y no importan `replace-logo.js` ni los generadores, porque se ejecutan al cargarse.

- Cada caso copia `package.json`, `scripts/` y `assets/` a una carpeta temporal, enlaza `node_modules` y borra la carpeta al terminar.
- Comandos: `node scripts/replace-logo.js [--logo <png>]` y `npm run setup`, ejecutados en la copia.
- Se comprueba el código de salida, stderr y el contenido de `output/*.pptx`.
- Del reto solo se pueden importar `jszip` y `createSolidPng`, que ya existen.
- Los valores esperados se derivan de la plantilla y del PNG.
- Si un caso modifica la plantilla, primero comprueba que el XML ha cambiado de verdad.

En fase Roja se ejecutan con `node --test`, porque el script `test` aún no existe.

**Estado en Rojo:** "Falla" es el comportamiento que falta. "Pasa" protege algo que ya funciona. Se esperan 16 fallos y 4 aciertos.

### Positivos

| ID | Caso | Resultado esperado | En Rojo |
|---|---|---|---|
| P-01 | Los tres logos de referencia | C1-C4 en cada salida | Falla |
| P-02 | `--logo` más ancho que el marco | C1-C4, `W' = W` y el mismo marco en las tres salidas | Falla |
| P-03 | Logo con la misma proporción que el marco. El test fija el marco a un múltiplo exacto del PNG, porque el de la plantilla no es exactamente 2:1 | El marco no cambia | Pasa |
| P-04 | `<a:xfrm>` con `rot`, saltos de línea y atributos en orden inverso | C1-C4 y O4 | Falla |
| P-05 | Plantilla con `<a:srcRect>` en el logo | El `<a:srcRect>` desaparece y se cumplen C1-C4 | Falla |
| P-06 | Entradas del ZIP | O1 | Falla |
| P-07 | Resto del contenido del paquete | O2 y O3 | Pasa |
| P-08 | Imagen incrustada | O5 | Pasa |

### Fallos esperados

Todos comprueban la sección 5 completa, incluido que no se crea ningún `.pptx`.

| ID | Caso | En Rojo |
|---|---|---|
| F-01 | Logo con texto en lugar de un PNG | Falla |
| F-02 | Logo vacío | Falla |
| F-03 | PNG cortado: dentro de la cabecera, y justo antes de `IEND` | Falla |
| F-04 | PNG con ancho 0, y con alto 0 | Falla |
| F-05 | Firma PNG correcta, pero el primer bloque no es `IHDR` | Falla |
| F-06 | Plantilla sin marcador | Pasa |
| F-07 | Plantilla con dos `<p:pic>` marcados | Falla |
| F-08 | Logo sin `<a:xfrm>`, o con él pero sin `<a:off>` o sin `<a:ext>` | Falla |
| F-09 | Marco con tamaño 0 o negativo, o con posición o tamaño no enteros | Falla |

### Setup

| ID | Caso | Resultado esperado | En Rojo |
|---|---|---|---|
| S-01 | Plantilla y logos presentes | Código 0 y ningún archivo cambia | Falla |
| S-02 | Falta un logo | Se crea solo ese; los demás archivos no cambian | Falla |
| S-03 | Falta la plantilla | Se crea, los logos no cambian y `replace` cumple C1-C4 con ella | Falla |

## 8. Criterios de aceptación

1. En una copia limpia, `npm install && npm run setup && npm run replace` termina en 0 y no modifica la plantilla ni los logos.
2. `npm test` pasa los 20 casos, sin dependencias nuevas.
3. Tras convertir las tres salidas a PDF con LibreOffice, `pdfimages -list` da la misma resolución horizontal y vertical para cada logo.
4. `createSolidPng` genera los mismos bytes que en `develop`.
5. El diff contiene solo los archivos de la sección 2 y esta spec, además del `.gitignore` ya modificado. No incluye `output/*.pptx`.
6. `SOLUTION.md` explica contain frente a los tres slots de producción: contain sirve para cualquier proporción sin tocar la plantilla, a cambio de que los logos altos se vean más pequeños y de no reproducir el esquema de producción.
7. El usuario abre las tres salidas en PowerPoint (sirve la versión web) sin aviso de reparación. Es el único criterio que no se puede comprobar en este entorno.
