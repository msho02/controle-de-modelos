# Monta as fontes do Concat: cada fonte do CapCut (só as que têm acento) ganha os emojis de iPhone dentro.
# O Concat não mistura duas fontes num mesmo título, então letra e emoji precisam estar no mesmo arquivo.
#
# Uso: python ferramentas/fontes-concat.py [pasta-de-saida]
#   saída padrão: biblioteca/fontes-concat (arquivos .ttf + fontes.json, que o app lê ao criar o projeto do Concat)
# Precisa do fontTools (pip install fonttools) e de internet só na 1ª vez (emojis do pacote emoji-datasource-apple, 64 px).
import io, json, os, re, sys, unicodedata, urllib.request
from concurrent.futures import ThreadPoolExecutor
from fontTools.ttLib import TTFont, newTable
from fontTools.ttLib.tables._c_m_a_p import CmapSubtable
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAIDA = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(RAIZ, 'biblioteca', 'fontes-concat')
PACOTE = 'https://cdn.jsdelivr.net/npm/emoji-datasource-apple@16.0.0/'
PNGS = os.path.join(SAIDA, 'emoji-64')
PX = 64            # tamanho das imagens
PPEM = 54          # a imagem de 64 px ocupa 64/54 ≈ 1,19 da altura da letra (parecido com o iPhone)
BAIXO = 0.18       # quanto o emoji desce abaixo da linha de base (fração do em)

LOCAL = os.environ.get('LOCALAPPDATA', '')
CAPCUT = os.path.join(LOCAL, 'CapCut', 'User Data')
SISTEMA = os.path.join(CAPCUT, 'Resources', 'Font', 'SystemFont')

# Nome no Concat → arquivo do CapCut (procurado pelo nome nas pastas do CapCut).
# Todas começam com "CapCut": ficam juntas na lista e não batem com fontes que o Concat já traz (ele tem uma Anton própria).
FONTES = [
    ('CapCut Padrão', 'en.ttf'),                    # a fonte padrão do CapCut (Metropolis Medium)
    ('CapCut Sans', 'CapCutSansText-Regular.otf'),
    ('CapCut Sans Médio', 'CapCutSansText-Medium.otf'),
    ('CapCut Sans Negrito', 'CapCutSansText-Bold.otf'),
    ('CapCut Anton', 'Anton-Regular.ttf'),
    ('CapCut Montserrat', 'Montserrat-Bold.otf'),
    ('CapCut Coiny', 'Coiny-Regular.ttf'),
    ('CapCut Corben', 'Corben-Bold.ttf'),
    ('CapCut Bounce House', 'BounceHouse-Regular.otf'),
    ('CapCut Amatic', 'AmaticSC-Bold.ttf'),
    ('CapCut DynaPuff', 'DynaPuff-SemiBold.ttf'),
    ('CapCut Sigmar', 'SigmarOne-Regular.ttf'),
    ('CapCut Stilu', 'Stilu-Regular.otf'),
    ('CapCut True Fate', 'font.ttf'),
]


def acharArquivo(nome):
    if os.path.isfile(os.path.join(SISTEMA, nome)):
        return os.path.join(SISTEMA, nome)
    for pasta, _, arquivos in os.walk(os.path.join(CAPCUT, 'Cache')):
        if 'MACOSX' in pasta:
            continue
        if nome in arquivos:
            return os.path.join(pasta, nome)
    return None


def semAcento(texto):
    return unicodedata.normalize('NFKD', texto).encode('ascii', 'ignore').decode()


def baixar(url):
    with urllib.request.urlopen(url, timeout=30) as r:
        return r.read()


# Lista de emojis: cada imagem com as sequências que a escrevem (com e sem FE0F).
# Tons de pele usam a imagem sem tom (o pacote leve não traz as 1875 variações).
def listaEmojis():
    os.makedirs(PNGS, exist_ok=True)
    caminho = os.path.join(PNGS, 'emoji.json')
    if not os.path.exists(caminho):
        open(caminho, 'wb').write(baixar(PACOTE + 'emoji.json'))
    dados = json.load(open(caminho, encoding='utf-8'))
    emojis = []
    for e in dados:
        if not e.get('has_img_apple'):
            continue
        seqs = {e['unified']}
        if e.get('non_qualified'):
            seqs.add(e['non_qualified'])
        for v in (e.get('skin_variations') or {}).values():
            seqs.add(v['unified'])
            if v.get('non_qualified'):
                seqs.add(v['non_qualified'])
        emojis.append((e['image'], sorted(seqs)))
    faltando = [img for img, _ in emojis if not os.path.exists(os.path.join(PNGS, img))]
    if faltando:
        print(f'baixando {len(faltando)} emojis...')
        def um(img):
            open(os.path.join(PNGS, img), 'wb').write(baixar(PACOTE + 'img/apple/64/' + img))
        with ThreadPoolExecutor(8) as ex:
            list(ex.map(um, faltando))
    return emojis


def cps(seq):
    return [int(x, 16) for x in seq.lower().split('-')]


# CFF (.otf) vira TrueType: assim todos os glifos novos são vazios no glyf.
def paraTrueType(font):
    if 'glyf' in font:
        return font
    ordem = font.getGlyphOrder()
    gs = font.getGlyphSet()
    glyf = {}
    for n in ordem:
        pen = TTGlyphPen(gs)
        try:
            gs[n].draw(Cu2QuPen(pen, 1.0, reverse_direction=True))
            glyf[n] = pen.glyph()
        except Exception:
            glyf[n] = TTGlyphPen(None).glyph()
    from fontTools.fontBuilder import FontBuilder
    font['loca'] = newTable('loca')
    t = newTable('glyf')
    t.glyphOrder = ordem
    t.glyphs = glyf
    font['glyf'] = t
    del font['CFF ']
    if 'VORG' in font:
        del font['VORG']
    font['maxp'] = newTable('maxp')
    m = font['maxp']
    m.tableVersion = 0x00010000
    for k in ('numGlyphs', 'maxZones', 'maxTwilightPoints', 'maxStorage', 'maxFunctionDefs', 'maxInstructionDefs',
              'maxStackElements', 'maxSizeOfInstructions', 'maxComponentElements', 'maxPoints', 'maxContours',
              'maxCompositePoints', 'maxCompositeContours', 'maxComponentDepth'):
        setattr(m, k, 0)
    m.maxZones = 1
    font['head'].glyphDataFormat = 0
    font['head'].indexToLocFormat = 0
    font['post'].formatType = 2.0
    font['post'].extraNames = []
    font['post'].mapping = {}
    font['post'].glyphOrder = ordem
    font.sfntVersion = '\x00\x01\x00\x00'
    return font


def renomear(font, familia):
    ps = re.sub(r'[^A-Za-z0-9]', '', semAcento(familia)) + '-Regular'
    nome = font['name']
    nome.names = [r for r in nome.names if r.nameID not in (1, 2, 3, 4, 6, 16, 17, 21, 22)]
    for i, v in ((1, familia), (2, 'Regular'), (3, ps), (4, familia), (6, ps)):
        nome.setName(v, i, 3, 1, 0x409)
    # Peso normal: o Concat trata cada arquivo como uma família só.
    font['OS/2'].fsSelection = (font['OS/2'].fsSelection & ~0b1100001) | 0b1000000
    font['head'].macStyle = 0


def novoCmap(mapa, comFE0F=()):
    t = newTable('cmap')
    t.tableVersion = 0
    t.tables = []
    bmp = {k: v for k, v in mapa.items() if k <= 0xFFFF}
    for plat, enc, fmt, m in ((0, 3, 4, bmp), (3, 1, 4, bmp), (0, 4, 12, mapa), (3, 10, 12, mapa)):
        s = CmapSubtable.newSubtable(fmt)
        s.platformID, s.platEncID, s.language, s.cmap = plat, enc, 0, dict(m)
        t.tables.append(s)
    # Emoji seguido do FE0F (o normal no celular): sem esta tabela o Concat acha que a fonte não tem e usa o emoji do Windows.
    if comFE0F:
        s = CmapSubtable.newSubtable(14)
        s.platformID, s.platEncID, s.language, s.cmap = 0, 5, 0, {}
        s.uvsDict = {0xFE0F: [(c, mapa[c]) for c in sorted(comFE0F)]}
        t.tables.append(s)
    return t


# Junta as regras de sequência (ccmp) ao GSUB que a fonte já tem, sem apagar ligaduras e afins dela.
def juntarGsub(font, fea):
    copia = TTFont()
    copia.setGlyphOrder(font.getGlyphOrder())
    addOpenTypeFeaturesFromString(copia, fea, tables=['GSUB'])
    novo = copia['GSUB'].table
    g = font['GSUB'].table if 'GSUB' in font else None
    if g is None or not g.LookupList or not g.FeatureList or not g.ScriptList:
        font['GSUB'] = copia['GSUB']
        return
    base = len(g.LookupList.Lookup)
    g.LookupList.Lookup.extend(novo.LookupList.Lookup)
    g.LookupList.LookupCount = len(g.LookupList.Lookup)
    from fontTools.ttLib.tables import otTables as ot
    nossos = [base + i for i in range(len(novo.LookupList.Lookup))]
    # A fonte já tem ccmp: as regras dos emojis entram nele (o leitor usa só o primeiro ccmp que acha).
    jaTem = [r.Feature for r in g.FeatureList.FeatureRecord if r.FeatureTag == 'ccmp']
    for f in jaTem:
        f.LookupListIndex = sorted(set(f.LookupListIndex) | set(nossos))
        f.LookupCount = len(f.LookupListIndex)
    fr = ot.FeatureRecord()
    fr.FeatureTag = 'ccmp'
    fr.Feature = ot.Feature()
    fr.Feature.FeatureParams = None
    fr.Feature.LookupListIndex = [base + i for i in range(len(novo.LookupList.Lookup))]
    fr.Feature.LookupCount = len(fr.Feature.LookupListIndex)
    g.FeatureList.FeatureRecord.append(fr)
    g.FeatureList.FeatureCount = len(g.FeatureList.FeatureRecord)
    idx = len(g.FeatureList.FeatureRecord) - 1
    tags = {s.ScriptTag for s in g.ScriptList.ScriptRecord}
    for script in ('DFLT', 'latn'):
        if script not in tags:
            sr = ot.ScriptRecord()
            sr.ScriptTag = script
            sr.Script = ot.Script()
            sr.Script.LangSysRecord = []
            sr.Script.LangSysCount = 0
            ls = ot.LangSys()
            ls.LookupOrder = None
            ls.ReqFeatureIndex = 0xFFFF
            ls.FeatureIndex = []
            ls.FeatureCount = 0
            sr.Script.DefaultLangSys = ls
            g.ScriptList.ScriptRecord.append(sr)
    g.ScriptList.ScriptRecord.sort(key=lambda s: s.ScriptTag)
    g.ScriptList.ScriptCount = len(g.ScriptList.ScriptRecord)
    for sr in g.ScriptList.ScriptRecord:
        langs = [sr.Script.DefaultLangSys] if sr.Script.DefaultLangSys else []
        langs += [l.LangSys for l in sr.Script.LangSysRecord]
        for ls in langs:
            if not any(g.FeatureList.FeatureRecord[i].FeatureTag == 'ccmp' for i in ls.FeatureIndex):
                ls.FeatureIndex.append(idx)
    # A lista de recursos precisa ficar em ordem alfabética (o leitor procura por busca binária).
    ordem = sorted(range(len(g.FeatureList.FeatureRecord)), key=lambda i: (g.FeatureList.FeatureRecord[i].FeatureTag, i))
    novoIndice = {velho: novo for novo, velho in enumerate(ordem)}
    g.FeatureList.FeatureRecord = [g.FeatureList.FeatureRecord[i] for i in ordem]
    for sr in g.ScriptList.ScriptRecord:
        langs = [sr.Script.DefaultLangSys] if sr.Script.DefaultLangSys else []
        langs += [l.LangSys for l in sr.Script.LangSysRecord]
        for ls in langs:
            ls.FeatureIndex = sorted(novoIndice[i] for i in ls.FeatureIndex)
            ls.FeatureCount = len(ls.FeatureIndex)
            if ls.ReqFeatureIndex != 0xFFFF:
                ls.ReqFeatureIndex = novoIndice[ls.ReqFeatureIndex]


def montar(familia, origem, emojis, destino):
    font = paraTrueType(TTFont(origem))
    upm = font['head'].unitsPerEm
    ordem = list(font.getGlyphOrder())
    existentes = set(ordem)
    mapa = dict(font.getBestCmap() or {})
    hmtx = font['hmtx'].metrics
    vazio = TTGlyphPen(None).glyph()
    glyf = font['glyf']
    avanco = round((PX + 4) / PPEM * upm)

    def novoGlifo(nome, largura):
        if nome in existentes:
            return
        ordem.append(nome)
        existentes.add(nome)
        glyf.glyphs[nome] = vazio
        hmtx[nome] = (largura, 0)

    imagens = {}
    ligs = {}
    for img, seqs in emojis:
        nome = 'emj_' + img[:-4].replace('-', '_')
        novoGlifo(nome, avanco)
        imagens[nome] = os.path.join(PNGS, img)
        # Também a forma sem nenhum FE0F (o app tira esse caractere invisível dos títulos antes de exportar).
        todas = {tuple(cps(s)) for s in seqs}
        todas |= {tuple(x for x in c if x != 0xFE0F) for c in todas}
        for c in sorted(todas, key=len):
            if len(c) == 1:
                mapa[c[0]] = nome   # o emoji vale mais que um símbolo da própria fonte (♥, ☺...)
            else:
                ligs.setdefault(tuple(c), nome)
    # Peças das sequências (ZWJ, FE0F, tons de pele, letras das bandeiras) sem glifo próprio: invisíveis e sem largura.
    for seq in list(ligs):
        for c in seq:
            if c not in mapa:
                n = 'emjc_%04X' % c
                novoGlifo(n, 0)
                mapa[c] = n
    font.setGlyphOrder(ordem)
    glyf.glyphOrder = ordem
    comFE0F = {seq[0] for seq in ligs if len(seq) >= 2 and seq[1] == 0xFE0F}
    font['cmap'] = novoCmap(mapa, comFE0F)
    linhas = ['languagesystem DFLT dflt;', 'languagesystem latn dflt;', 'lookup emoji {']
    for seq, nome in sorted(ligs.items(), key=lambda x: -len(x[0])):
        linhas.append('  sub ' + ' '.join(mapa[c] for c in seq) + ' by ' + nome + ';')
    linhas += ['} emoji;', 'feature ccmp { lookup emoji; } ccmp;']
    juntarGsub(font, '\n'.join(linhas))

    # Imagens (CBDT/CBLC): uma estrela de PPEM, glifos coloridos em grupos de índices seguidos.
    ids = sorted(font.getGlyphID(n) for n in imagens)
    grupos = []
    for i in ids:
        if grupos and grupos[-1][-1] == i - 1:
            grupos[-1].append(i)
        else:
            grupos.append([i])
    asc = PX - round(BAIXO * PPEM)
    adv = PX + 4
    X = ['<?xml version="1.0" encoding="UTF-8"?>', '<ttFont>', '<CBDT><header version="3.0"/><strikedata index="0">']
    for i in ids:
        n = ordem[i]
        X.append(f'<cbdt_bitmap_format_17 name="{n}"><SmallGlyphMetrics><height value="{PX}"/><width value="{PX}"/>'
                 f'<BearingX value="2"/><BearingY value="{asc}"/><Advance value="{adv}"/></SmallGlyphMetrics>'
                 f'<extfileimagedata value="{imagens[n]}"/></cbdt_bitmap_format_17>')
    X.append('</strikedata></CBDT><CBLC><header version="3.0"/><strike index="0"><bitmapSizeTable>')
    for d in ('hori', 'vert'):
        X.append(f'<sbitLineMetrics direction="{d}"><ascender value="{asc}"/><descender value="{asc - PX}"/>'
                 f'<widthMax value="{adv}"/><caretSlopeNumerator value="0"/><caretSlopeDenominator value="0"/>'
                 '<caretOffset value="0"/><minOriginSB value="0"/><minAdvanceSB value="0"/><maxBeforeBL value="0"/>'
                 '<minAfterBL value="0"/><pad1 value="0"/><pad2 value="0"/></sbitLineMetrics>')
    X.append(f'<colorRef value="0"/><startGlyphIndex value="{ids[0]}"/><endGlyphIndex value="{ids[-1]}"/>'
             f'<ppemX value="{PPEM}"/><ppemY value="{PPEM}"/><bitDepth value="32"/><flags value="1"/></bitmapSizeTable>')
    for g in grupos:
        X.append(f'<eblc_index_sub_table_1 imageFormat="17" firstGlyphIndex="{g[0]}" lastGlyphIndex="{g[-1]}">')
        X += [f'<glyphLoc name="{ordem[i]}"/>' for i in g]
        X.append('</eblc_index_sub_table_1>')
    X.append('</strike></CBLC></ttFont>')
    xml = destino + '.cbdt.ttx'
    open(xml, 'w', encoding='utf-8').write('\n'.join(X))
    try:
        font.importXML(xml)
    finally:
        os.remove(xml)
    renomear(font, familia)
    for t in ('DSIG', 'hdmx', 'LTSH', 'VDMX'):
        if t in font:
            del font[t]
    tmp = destino + '.tmp'
    font.save(tmp)
    os.replace(tmp, destino)


def main():
    os.makedirs(SAIDA, exist_ok=True)
    emojis = listaEmojis()
    feitas = []
    for familia, arquivo in FONTES:
        origem = acharArquivo(arquivo)
        if not origem:
            print(f'  sem {arquivo} no CapCut, pulei {familia}')
            continue
        nome = re.sub(r'[^A-Za-z0-9]+', '-', semAcento(familia)).strip('-').lower() + '.ttf'
        montar(familia, origem, emojis, os.path.join(SAIDA, nome))
        feitas.append({'familia': familia, 'arquivo': nome})
        print(f'  {familia}: {nome} ({os.path.getsize(os.path.join(SAIDA, nome)) // 1024} KB)')
    json.dump({'fontes': feitas}, open(os.path.join(SAIDA, 'fontes.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'{len(feitas)} fontes em {SAIDA}')


if __name__ == '__main__':
    main()
