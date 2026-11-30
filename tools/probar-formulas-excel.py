#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""tools/probar-formulas-excel.py - que ningun .xlsx salga con una formula rota.

    python tools/probar-formulas-excel.py                  los dos libros del proyecto
    python tools/probar-formulas-excel.py ruta.xlsx [...]   los que se le digan

POR QUE EXISTE. El 29 nov 2026 Abraham abrio
`historico/modelo-punto-equilibrio.xlsx` y Excel le ofrecio "recuperar el maximo
de contenido posible". El motivo, que el propio Excel escribio:

    Registros quitados: Formula de /xl/worksheets/sheet4.xml parte
    Registros quitados: Formula de /xl/worksheets/sheet5.xml parte

Era `TEXT(ROUNDUP(...,0))` --TEXT llamada con UN argumento, y necesita dos: el
valor y el formato--. Un error de sintaxis. Estaba asi desde el 25 de octubre,
en las dos hojas que mas se miran (Escenarios y Meta), y NADIE lo vio en un mes
porque nada mira una formula hasta que una persona abre el archivo: ni el
generador, ni openpyxl al releerlo, ni la vista previa.

Y ese es el agujero que esto tapa. No comprueba que el numero este bien --eso lo
dice Excel calculando--: comprueba que la formula SE PUEDA LEER.

POR QUE LEE EL ZIP Y NO USA openpyxl. Una herramienta que usa la misma
biblioteca que escribio el archivo no mide: repite (regla 63). openpyxl guarda
la formula como la cadena que le dieron y la devuelve igual, asi que validar con
el nada demuestra. Esto abre el .xlsx como lo que es --un zip con XML-- y lee el
`<f>` tal y como lo va a leer Excel.

SE HA VISTO EN ROJO: contra la copia de octubre sin tocar encontraba las 6
formulas malas (5 en Escenarios, 1 en Meta). La evidencia, en
`cambios/2026-11-29-formato-excel.md`.
"""
import os
import re
import sys
import zipfile

# Aridad de las funciones que usan los libros de este proyecto. Es una lista
# BLANCA a proposito: una funcion que no este aqui se reporta, para que quien
# anada una nueva escriba su aridad en vez de que pase sin mirar (regla 37).
ARIDAD = {
    'IF': (2, 3), 'IFERROR': (2, 2), 'OR': (1, 255), 'AND': (1, 255),
    'NOT': (1, 1), 'SUM': (1, 255), 'MIN': (1, 255), 'MAX': (1, 255),
    'ROUND': (2, 2), 'ROUNDUP': (2, 2), 'ROUNDDOWN': (2, 2), 'ABS': (1, 1),
    'TEXT': (2, 2), 'AVERAGE': (1, 255), 'COUNT': (1, 255), 'COUNTA': (1, 255),
    'SUMPRODUCT': (1, 255), 'INT': (1, 1), 'CEILING': (2, 2), 'FLOOR': (2, 2),
    'INDEX': (2, 4), 'MATCH': (2, 3), 'VLOOKUP': (3, 4), 'IFS': (2, 254),
}

DESESCAPE = [('&lt;', '<'), ('&gt;', '>'), ('&quot;', '"'), ('&apos;', "'")]


def desescapar(t):
    """El XML guarda `<` como `&lt;` y los acentos como `&#237;`. Hay que
    deshacerlo ANTES de contar comillas y parentesis, o `&quot;` se cuenta como
    cuatro caracteres cualesquiera y el contador de comillas miente."""
    t = re.sub(r'&#(\d+);', lambda m: chr(int(m.group(1))), t)
    for a, b in DESESCAPE:
        t = t.replace(a, b)
    return t.replace('&amp;', '&')      # este, el ultimo: deshace los demas


def partir_argumentos(expr):
    """Parte por las comas de nivel 0. Las comas dentro de otro parentesis o
    dentro de un texto entrecomillado NO separan argumentos."""
    nivel = 0
    comillas = False
    partes = ['']
    for ch in expr:
        if ch == '"':
            comillas = not comillas
        if not comillas:
            if ch == '(':
                nivel += 1
            elif ch == ')':
                nivel -= 1
            elif ch == ',' and nivel == 0:
                partes.append('')
                continue
        partes[-1] += ch
    return partes


def revisar(formula):
    """Devuelve la lista de motivos por los que Excel no podria leerla."""
    malos = []
    if formula.count('"') % 2:
        malos.append('comillas sin cerrar')
    for m in re.finditer(r'\b([A-Z][A-Z0-9\.]{1,15})\(', formula):
        nombre = m.group(1)
        if nombre not in ARIDAD:
            malos.append('%s: funcion no conocida (anade su aridad a ARIDAD)' % nombre)
            continue
        # recorre hasta el parentesis que cierra el suyo
        i = m.end()
        nivel, comillas, j = 1, False, i
        while j < len(formula) and nivel > 0:
            c = formula[j]
            if c == '"':
                comillas = not comillas
            elif not comillas:
                if c == '(':
                    nivel += 1
                elif c == ')':
                    nivel -= 1
            j += 1
        if nivel != 0:
            malos.append('%s: parentesis sin cerrar' % nombre)
            continue
        args = partir_argumentos(formula[i:j - 1])
        minimo, maximo = ARIDAD[nombre]
        if not (minimo <= len(args) <= maximo):
            malos.append('%s: %d argumento(s), necesita %s'
                         % (nombre, len(args),
                            str(minimo) if minimo == maximo
                            else 'entre %d y %d' % (minimo, maximo)))
    return malos


def revisar_libro(ruta):
    if not os.path.exists(ruta):
        print('  NO EXISTE: %s' % ruta)
        return 1, 0
    hallazgos, total = [], 0
    with zipfile.ZipFile(ruta) as z:
        hojas = sorted(n for n in z.namelist()
                       if re.match(r'xl/worksheets/sheet\d+\.xml$', n))
        for hoja in hojas:
            xml = z.read(hoja).decode('utf-8')
            for celda, cruda in re.findall(
                    r'<c r="([A-Z]+\d+)"[^>]*><f>([^<]*)</f>', xml):
                total += 1
                f = desescapar(cruda)
                for motivo in revisar(f):
                    hallazgos.append((hoja.split('/')[-1], celda, motivo, f))
    print('  %-46s %3d formulas' % (os.path.basename(ruta), total), end='')
    if not hallazgos:
        print('  ok')
        return 0, total
    print('  %d CON PROBLEMA' % len(hallazgos))
    for hoja, celda, motivo, f in hallazgos:
        print('      %s %-5s %s' % (hoja, celda, motivo))
        print('        %s' % f[:110])
    return len(hallazgos), total


def main():
    rutas = sys.argv[1:] or ['historico/modelo-punto-equilibrio.xlsx',
                             'mapa-trabajo/Precios-por-canal.xlsx']
    print('\n  Formulas que Excel no podria leer:')
    fallos = total = 0
    for r in rutas:
        f, t = revisar_libro(r)
        fallos += f
        total += t
    print('\n%s: %d formulas en %d libro(s).\n'
          % ('TODO BIEN' if fallos == 0 else 'HAY %d ROTA(S)' % fallos,
             total, len(rutas)))
    return 0 if fallos == 0 else 1


if __name__ == '__main__':
    sys.exit(main())
