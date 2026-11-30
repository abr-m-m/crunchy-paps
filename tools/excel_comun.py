#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""tools/excel_comun.py - lo que comparten los libros de Excel del proyecto.

POR QUE EXISTE. Habia DOS copias de la misma funcion de formato, una en
`tools/precios-por-canal.py` y otra en `historico/modelo.py`, y el 29 nov 2026
SE SEPARARON: arregle en una el tope de ancho que estrechaba columnas y escribi
en la otra que "aqui no muerde" sin medirlo -- y si mordia. Dos copias de algo
es como una se queda vieja; es la misma leccion que el escapador de `panel.js`
esa misma manana.

Y la consulta a produccion estaba solo en el generador de precios, asi que el
modelo de punto de equilibrio TECLEABA a mano numeros que la base ya tiene. Eso
costo un precio de venta $22 cuando se cobran $26: 15.4 % de error en la entrada
mas sensible de un punto de equilibrio.

LA REGLA QUE ESTE MODULO HACE FACIL DE CUMPLIR:
**un numero que existe medido en produccion no se teclea.**
"""
from __future__ import annotations

import io
import json
import os
import subprocess

from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

PROD = 'xbyzarzyxiugrucyjwfn'
STG = 'dkwatbsaidlfjqjnfyrk'

# ── El formato acordado con Abraham el 28 nov 2026 ─────────────────────────
# Bahnschrift, encabezados con FONDO NEGRO y letra blanca, y NADA de ajuste de
# texto. Bahnschrift viene con Windows 10/11, asi que no se sustituye sola.
#
# VA EN EL GENERADOR, NUNCA EN EL .XLSX: los libros se reescriben enteros en
# cada corrida y un formato puesto a mano se pierde en la siguiente.
#
# EL AJUSTE DE TEXTO SE APAGA A PROPOSITO: una frase en una celda estrecha se
# convertia en una torre de una letra por renglon. Si algo no cabe se ENSANCHA
# LA COLUMNA (ver `ensanchar`), que era el problema de verdad.
LETRA = 'Bahnschrift'
NEGRO = '000000'
CABECERA = PatternFill('solid', fgColor=NEGRO)
F_CABECERA = Font(name=LETRA, bold=True, color='FFFFFF')


def sql(consulta: str, ref: str = PROD, etiqueta: str = 'excel'):
    """Lee la base por la CLI y devuelve las filas.

    Decodifica UTF-8 explicitamente: en Windows, `subprocess` con `text=True`
    usa la pagina de codigos del sistema y rompe los acentos -- una prueba de
    septiembre cazo justo esa regresion.

    Devuelve [] si algo falla; quien llama DEBE comprobar cuantas filas
    esperaba y gritar si no cuadran (regla 31: una medida que no puede decirte
    si llego no es una medida). Nunca «no hay datos» en silencio.
    """
    # Con el PID: un nombre fijo hace que dos procesos a la vez se pisen la
    # consulta y cada uno ejecute la del otro (le paso al mapa el 29 nov 2026,
    # con dos sesiones sobre el mismo checkout). Lo malo no es reventar: es
    # devolver filas plausibles de OTRA consulta.
    ruta = os.path.join(os.environ.get('TEMP', '/tmp'),
                        '_%s_%d.sql' % (etiqueta, os.getpid()))
    io.open(ruta, 'w', encoding='utf-8', newline='\n').write(consulta)
    salida = subprocess.run(
        ['supabase', 'db', 'query', '--linked', '--project-ref', ref, '-f', ruta],
        capture_output=True).stdout.decode('utf-8', 'replace')
    if '{' not in salida:
        return []
    try:
        return json.loads(salida[salida.index('{'):salida.rindex('}') + 1]).get('rows') or []
    except ValueError:
        return []


def ensanchar(ws, tope: int = 46):
    """La otra mitad de «nada de ajuste de texto»: si algo no cabe, se ENSANCHA
    LA COLUMNA. Apagar el ajuste sin esto solo cambia una fea por otra -- antes
    una frase se partia en una torre de letras, ahora se cortaria.

    LO QUE NO MIDE, y cada exclusion salio de mirar un archivo:

    - FORMULAS: Excel ensena el resultado, no el `=ROUND(...)`. Medir el fuente
      dio 22 falsas alarmas la primera vez.
    - CELDAS FUSIONADAS: el titulo de una hoja ocupa toda la fila; medirlo
      ensancharia la columna A a 300.
    - PARRAFOS (texto de mas de `tope`): la columna A de «Escenarios» guarda una
      nota de 109 caracteres y NINGUNA anchura razonable la contiene. Medirlas
      como etiquetas llevo la columna de 40 a 80 en cinco de siete hojas: mas
      ancha, y peor. Un parrafo se lee entero haciendo clic en la celda.

    Queda una garantia que se dice en una linea: TODO lo que podria caber en una
    columna de tabla, cabe. Y solo SUBE anchos, nunca los baja.
    """
    fusionadas = set()
    for rango in ws.merged_cells.ranges:
        for fila in ws[str(rango)]:
            for c in fila:
                fusionadas.add(c.coordinate)
    necesario = {}
    for fila in ws.iter_rows():
        for c in fila:
            v = c.value
            if not isinstance(v, str) or v.startswith('='):
                continue
            if c.coordinate in fusionadas or len(v) > tope:
                continue
            letra = get_column_letter(c.column)
            necesario[letra] = max(necesario.get(letra, 0), len(v))
    for letra, largo in necesario.items():
        actual = ws.column_dimensions[letra].width or 8.43
        # EL TOPE LIMITA EL CRECIMIENTO, NO EL ANCHO FINAL. Escrito como
        # `min(tope, max(actual, ...))` esta linea BAJA una columna que alguien
        # puso mas ancha a proposito -- estrechaba de 70 a 46 la columna de las
        # notas en los dos libros. +2 de aire para la negrita de las cabeceras.
        ws.column_dimensions[letra].width = max(actual, min(tope + 2, largo + 2))


def aplicar_formato(wb, tope: int = 46):
    """La pasada final. Se llama JUSTO ANTES de `wb.save`.

    Cambiar el estilo «Normal» NO basta, y se vio mirando el archivo: de 530
    celdas, 324 seguian en Calibri. Es de openpyxl -- en cuanto a una celda se
    le pone un relleno, una alineacion o un formato de numero, queda apuntando a
    la fuente numero 0 de la tabla, que es la Calibri que nacio con el libro; el
    estilo «Normal» solo manda en las celdas que nadie toco. Asi que se recorren
    TODAS y se les impone la familia, conservando lo que cada una quiso decir.
    """
    wb._named_styles['Normal'].font = Font(name=LETRA, size=11)
    for hoja in wb.worksheets:
        ensanchar(hoja, tope)
        for fila in hoja.iter_rows():
            for celda in fila:
                f = celda.font
                celda.font = Font(name=LETRA, size=f.size, bold=f.bold,
                                  italic=f.italic, color=f.color,
                                  underline=f.underline)
                a = celda.alignment
                if a.wrap_text:
                    celda.alignment = Alignment(horizontal=a.horizontal,
                                                vertical=a.vertical,
                                                wrap_text=False)
