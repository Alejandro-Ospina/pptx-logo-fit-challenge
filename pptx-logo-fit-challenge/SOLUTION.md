# Solución: logo sin deformación

## Enfoque: contain sobre un único marco

El script ya cambiaba los bytes de la imagen, pero dejaba intacto el marco de la plantilla, así que PowerPoint estiraba el logo hasta llenarlo. Ahora, además de cambiar la imagen, `scripts/replace-logo.js` ajusta el marco (`<a:xfrm>`) a la proporción del PNG:

1. `readPngSize` (en `scripts/pngUtils.js`) valida el PNG (firma, `IHDR` primero, bloques completos hasta `IEND`, ancho y alto distintos de 0) y devuelve su tamaño en píxeles.
2. Se localiza el único `<p:pic>` con el marcador `d.unifiedLogo` y se lee su posición `(X, Y)` y tamaño `W × H`.
3. Se calcula el marco contenido, en EMU:

   ```text
   si w·H ≥ h·W:   W' = W                H' = round(W·h / w)
   si no:          H' = H                W' = round(H·w / h)

   X' = X + floor((W − W') / 2)
   Y' = Y + floor((H − H') / 2)
   ```

   El logo conserva su proporción, ocupa el máximo posible dentro del marco original y comparte su centro.
4. Se reescriben solo `x`, `y`, `cx` y `cy`; los demás atributos (`rot`, por ejemplo) y los `<a:ext uri="...">` de `extLst` no se tocan. Si el logo tenía un `<a:srcRect>` heredado, se elimina: un recorte volvería a deformar la imagen dentro del marco nuevo.
5. El XML se inserta por posición, no con `String.replace`, para que un `$` de la plantilla se conserve literal. El ZIP de salida tiene las mismas entradas que la plantilla y solo cambian `slide1.xml` y la imagen.

Si el logo no es un PNG válido, la plantilla no tiene exactamente un `<p:pic>` marcado o su `<a:xfrm>` no tiene posición y tamaño enteros (con tamaño positivo), el script termina con código 1, explica el motivo en stderr y no escribe ninguna salida. Todas las validaciones ocurren antes de escribir, así que un logo o una plantilla inválidos no dejan un resultado a medias.

Con la plantilla versionada (marco de 2286844 × 1143160 EMU, casi 2:1) y los logos de referencia:

| Logo | Píxeles | Ancho respecto al marco original |
|---|---|---|
| `square` | 120 × 120 | 50,0 % |
| `h_rectangle` | 210 × 120 | 87,5 % |
| `v_rectangle` | 85 × 120 | 35,4 % |

En los tres casos el logo ocupa el 100 % del alto del marco original.

## Tradeoffs frente a los tres placeholders de producción

En producción hay tres `<p:pic>` en la plantilla (uno por `logoSize`: `square`, `h_rectangle`, `v_rectangle`) y solo el que corresponde muestra el logo.

| | Contain sobre un marco (esta solución) | Tres placeholders (producción) |
|---|---|---|
| Plantilla | No se toca | Hay que editarla: tres marcos, uno por proporción |
| Proporciones | Cualquiera, incluidas las que no existen hoy | Solo las tres previstas; una cuarta exige cambiar la plantilla |
| Tamaño del logo | Un logo alto se ve más pequeño: el marco es apaisado y el `v_rectangle` ocupa el 35 % del ancho | Cada marco se puede dimensionar para su proporción, y el logo alto puede ocupar más |
| Coherencia con producción | No reproduce el esquema de producción | Es el esquema de producción |
| Lógica del script | Lee el PNG y calcula el marco | Debe enrutar por `logoSize` y ocultar los otros dos marcos |

Elegí contain porque resuelve el problema sin tocar la plantilla y sirve para cualquier logo. El precio es el de la tabla: los logos altos quedan más pequeños y la solución no se parece a lo que corre en producción. Si el diseño exige que cada proporción aproveche su propio espacio, los tres placeholders son la respuesta correcta; contain se puede conservar como respaldo para proporciones imprevistas.

## Cómo ejecutar y probar

```bash
npm install
npm run setup      # crea logos y plantilla solo si faltan; no sobrescribe nada
npm run replace    # escribe output/branded_{square,h_rectangle,v_rectangle}.pptx
npm run replace -- --logo ruta/al/logo.png   # el mismo logo en las tres salidas
npm test           # 20 casos, sin dependencias nuevas (Node 18.17+)
```

Los tests (`test/replace-logo.test.js`) usan el CLI como caja negra: cada caso trabaja en una copia temporal del reto y comprueba código de salida, stderr y el contenido de los `.pptx`. Cubren la geometría (el logo conserva su proporción, ocupa el máximo, queda dentro del marco original y comparte su centro), las invariantes OOXML, los errores de la sección 5 de `SPEC.md` y `npm run setup`.

## Verificación

- `npm test`: 20 de 20 en verde.
- Con `soffice --headless` se convirtieron las tres salidas a PDF. `pdfimages -list` da la misma resolución horizontal y vertical (96 × 96 ppi) en las tres. Como control, el script anterior da 48, 84 y 34 ppi en horizontal frente a 96 en vertical: la comprobación sí detecta la deformación.
- `npm run setup && npm run replace` en la carpeta real no cambia la plantilla ni los logos versionados.
- **Verificado en LibreOffice. Falta abrir las tres salidas en PowerPoint (sirve la versión web) para confirmar que no pide reparar el archivo.**

## Mejoras de post-entrega

- **Tema en la plantilla del generador.** `create-minimal-template.js` crea una plantilla sin tema y es probable que PowerPoint pida repararla. Solo se usa si falta la plantilla versionada; hay que añadirle un tema mínimo (parte de tema, relación desde el slide master y su `Override` en `[Content_Types].xml`).
- **Números mágicos antiguos.** `create-minimal-template.js` (tamaños del marco y del PNG de relleno, color), `generate-reference-logos.js` (tamaños y colores) y `pngUtils.js` (tabla CRC, tipo de color) no se tocaron y conservan números sin nombre.
- **Los logos de referencia versionados no coinciden con el generador.** Miden 120 × 120, 210 × 120 y 85 × 120, y el generador crearía 400 × 400, 600 × 200 y 200 × 600. Por eso `setup` nunca sobrescribe.
- **Proporciones extremas.** Con una imagen muy alargada, `H'` o `W'` puede redondear a 0 y dejar un marco sin área; habría que fijar un mínimo de 1 EMU.
- **Rutas absolutas en las relaciones.** Si una plantilla propia enlaza la imagen con una ruta absoluta (`/ppt/media/...`), el script no la resuelve bien y la imagen antigua queda en su sitio. La plantilla versionada usa rutas relativas.
- **Validación del PNG.** Se comprueba la estructura de los bloques, no su CRC ni los datos de imagen.
- **Alcance no cubierto.** Formatos distintos de PNG, logos dentro de un grupo y `--logo` sin valor.
- **Documentación.** `README.md` y `REVIEWER.md` siguen describiendo el script anterior como línea base ingenua.

## Registro del trabajo con IA

El registro completo de cómo se abordó el reto con IA (SDD, agentes, TDD y decisiones técnicas) está en [`docs/ai-session-history.md`](docs/ai-session-history.md).
