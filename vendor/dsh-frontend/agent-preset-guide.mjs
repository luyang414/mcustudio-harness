/**
 * Local help copy for the built-in Standard Agent preset. Upstream advertises
 * workflows, plugin management and PTC, none of which this product exposes
 * from the built-in roster. The build patches the shipped guide locales
 * instead of editing the vendored source.
 */
export const standardPresetGuideExplanations = {
  en: [
    '### How it works',
    'The agent calls tools directly to read and edit files, search, and run terminal commands. It includes planning, goals, read-only subagents when enabled, and context compaction.',
    '### When to choose it',
    'Start here for everyday coding, file work, research, and scripted batch processing. Standard mode does not include the MCU bundled Skills, knowledge-base queries, or peripheral editing; those belong to the MCU development preset.',
  ].join('\n\n'),
  zh: [
    '### 工作方式',
    'Agent 直接调用工具来读写文件、检索资料和执行终端命令。包含计划、目标、按配置启用的只读子智能体和上下文压缩。',
    '### 什么时候选',
    '日常编程、文件处理、资料整理和脚本化批处理可以从这里开始。标准模式不包含 MCU 随附嵌入式 Skill、知识库查询和外设编辑；这些能力属于 MCU 开发预设。',
  ].join('\n\n'),
  ja: [
    '### 仕組み',
    'エージェントはツールを直接呼び出してファイルの読み取りや編集、検索、ターミナルコマンドの実行を行います。計画、目標、有効時は読み取り専用サブエージェント、コンテキストの圧縮に対応しています。',
    '### 選ぶべき場面',
    '日々のコーディング、ファイル作業、調査、スクリプトによる一括処理はまずここから始めてください。標準モードには MCU の組み込みスキル、知識ベースの照会、周辺機器編集は含まれません。これらは MCU 開発プリセットで利用します。',
  ].join('\n\n'),
  es: [
    '### Cómo funciona',
    'El agente llama a las herramientas directamente para leer y editar archivos, buscar y ejecutar comandos de terminal. Incluye planificación, objetivos, subagentes de solo lectura cuando están habilitados y compactación del contexto.',
    '### Cuándo elegirlo',
    'Empiece aquí para coding diario, trabajo con archivos, investigación y procesamiento por lotes con scripts. El modo Estándar no incluye las Skills integradas de MCU, las consultas a la base de conocimiento ni la edición de periféricos; esas capacidades pertenecen al preset MCU.',
  ].join('\n\n'),
  fr: [
    '### Comment ça marche',
    'L’agent appelle directement les outils pour lire et modifier des fichiers, effectuer des recherches et exécuter des commandes de terminal. Il inclut la planification, les objectifs, les sous-agents en lecture seule lorsqu’ils sont activés et la compaction du contexte.',
    '### Quand le choisir',
    'Commencez ici pour le coding quotidien, le travail sur fichiers, la recherche et le traitement par lots scripté. Le mode Standard n’inclut pas les Skills embarquées MCU, les requêtes à la base de connaissances ni l’édition de périphériques ; ces capacités relèvent du preset MCU.',
  ].join('\n\n'),
  de: [
    '### Wie es funktioniert',
    'Der Agent ruft Tools direkt auf, um Dateien zu lesen und zu bearbeiten, zu suchen und Terminalbefehle auszuführen. Enthalten sind Planung, Ziele, schreibgeschützte Subagenten sofern aktiviert und Kontextkomprimierung.',
    '### Wann man es wählt',
    'Beginnen Sie hier mit alltäglichem Coding, Dateiarbeit, Recherche und skriptgesteuerter Stapelverarbeitung. Der Standardmodus enthält keine mitgelieferten MCU-Skills, keine Wissensdatenbank-Abfragen und keine Peripherie-Bearbeitung; diese Funktionen gehören zum MCU-Entwicklungspreset.',
  ].join('\n\n'),
  ru: [
    '### Как это работает',
    'Агент напрямую вызывает инструменты для чтения и редактирования файлов, поиска и выполнения команд терминала. Доступны планирование, цели, субагенты только для чтения при их включении и сжатие контекста.',
    '### Когда это выбирать',
    'Начните здесь с повседневного кодинга, работы с файлами, исследований и пакетной обработки скриптами. Стандартный режим не включает встроенные MCU-навыки, запросы к базе знаний и редактирование периферии; эти возможности относятся к пресету MCU.',
  ].join('\n\n'),
  pt: [
    '### Como funciona',
    'O agente chama ferramentas diretamente para ler e editar arquivos, pesquisar e executar comandos de terminal. Inclui planejamento, metas, subagentes somente leitura quando habilitados e compactação de contexto.',
    '### Quando escolher',
    'Comece aqui para coding diário, trabalho com arquivos, pesquisa e processamento em lote por scripts. O modo Padrão não inclui as Skills integradas de MCU, consultas à base de conhecimento nem edição de periféricos; esses recursos pertencem ao preset MCU.',
  ].join('\n\n'),
}

/**
 * Replace each shipped Standard guide explanation with the local one.
 * @param source - `ui-agent-preset` guide locale module source.
 * @returns Source with one local Standard explanation per locale.
 */
export function alignStandardPresetGuide(source) {
  let text = source
  for (const [locale, explanation] of Object.entries(standardPresetGuideExplanations)) {
    const declaration = `export const guide${locale[0].toUpperCase()}${locale.slice(1)}`
    const start = text.indexOf(declaration)
    if (start < 0 || text.indexOf(declaration, start + 1) >= 0) {
      throw new Error(`Standard preset guide overlay no longer matches: ${declaration}`)
    }
    const next = text.indexOf('\n/**', start)
    const end = next < 0 ? text.length : next
    const block = text.slice(start, end)
    const property = /(^  '?guideStandardExplanation'?: )[\s\S]*?\n(  '?guideStandardUsage'?:)/mu
    if (!property.test(block)) {
      throw new Error(`Standard preset guide overlay no longer matches: ${locale} explanation`)
    }
    const nextBlock = block.replace(property, (_match, prefix, suffix) =>
      `${prefix}${JSON.stringify(explanation)},\n${suffix}`)
    text = text.slice(0, start) + nextBlock + text.slice(end)
  }
  return text
}
