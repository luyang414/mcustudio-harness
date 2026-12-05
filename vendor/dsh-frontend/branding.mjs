import ts from 'typescript6'

// Product copy only. Upstream keys, module IDs, model IDs and source files stay intact.
const copy = {
  en: ['Model provider', 'Saved keys are encrypted on this device. Launch environment credentials are used as a fallback.', 'Configure a model provider to start coding with McuStudio Harness.', 'This conversation is busy. Wait for the current operation to finish and retry.', 'Check the configured model provider, API address and credentials.', 'Office preview is not available in this desktop app.'],
  zh: ['模型服务', '保存的密钥在本机加密存储；启动环境中的凭据作为回退。', '配置模型服务，开始使用 McuStudio Harness 开发。', '当前会话正忙，请等待当前操作结束后重试。', '请检查已配置的模型服务、API 地址和凭据。', '此桌面端暂不支持 Office 预览。'],
  ja: ['モデルプロバイダー', '保存したキーはこの端末で暗号化されます。起動環境の認証情報はフォールバックとして使われます。', 'モデルプロバイダーを設定して Agent Desktop で開発を始めましょう。', 'この会話は使用中です。現在の処理が終わってから再試行してください。', 'モデルプロバイダー、API アドレス、認証情報を確認してください。', 'このデスクトップアプリでは Office プレビューを利用できません。'],
  es: ['Proveedor de modelos', 'Las claves guardadas se cifran en este dispositivo. Las credenciales del entorno de inicio se usan como alternativa.', 'Configure un proveedor de modelos para empezar a programar con Agent Desktop.', 'Esta conversación está ocupada. Espere a que termine la operación y vuelva a intentarlo.', 'Compruebe el proveedor de modelos, la dirección API y las credenciales.', 'La vista previa de Office no está disponible en esta aplicación.'],
  fr: ['Fournisseur de modèles', 'Les clés enregistrées sont chiffrées sur cet appareil. Les identifiants de l’environnement de lancement servent de solution de repli.', 'Configurez un fournisseur de modèles pour développer avec Agent Desktop.', 'Cette conversation est occupée. Attendez la fin de l’opération puis réessayez.', 'Vérifiez le fournisseur de modèles, l’adresse API et les identifiants.', 'L’aperçu Office n’est pas disponible dans cette application.'],
  de: ['Modellanbieter', 'Gespeicherte Schlüssel werden auf diesem Gerät verschlüsselt. Zugangsdaten aus der Startumgebung dienen als Rückfalloption.', 'Konfigurieren Sie einen Modellanbieter, um mit Agent Desktop zu entwickeln.', 'Dieses Gespräch ist beschäftigt. Warten Sie auf das Ende des Vorgangs und versuchen Sie es erneut.', 'Prüfen Sie Modellanbieter, API-Adresse und Zugangsdaten.', 'Die Office-Vorschau ist in dieser Desktop-App nicht verfügbar.'],
  ru: ['Поставщик моделей', 'Сохранённые ключи шифруются на этом устройстве. Учётные данные среды запуска используются как резервные.', 'Настройте поставщика моделей для разработки с Agent Desktop.', 'Этот разговор занят. Дождитесь завершения операции и повторите попытку.', 'Проверьте поставщика моделей, адрес API и учётные данные.', 'Предпросмотр Office недоступен в этом приложении.'],
  pt: ['Provedor de modelos', 'As chaves salvas são criptografadas neste dispositivo. As credenciais do ambiente de inicialização são usadas como alternativa.', 'Configure um provedor de modelos para desenvolver com Agent Desktop.', 'Esta conversa está ocupada. Aguarde o fim da operação e tente novamente.', 'Verifique o provedor de modelos, o endereço da API e as credenciais.', 'A pré-visualização do Office não está disponível neste aplicativo.'],
}

const runningCopy = {
  en: ['Working', 'Working for {duration} ···'],
  zh: ['处理中', '处理中，用时 {duration} ···'],
  ja: ['処理中', '処理中、経過時間 {duration} ···'],
  es: ['Procesando', 'Procesando durante {duration} ···'],
  fr: ['Traitement en cours', 'Traitement en cours depuis {duration} ···'],
  de: ['In Bearbeitung', 'In Bearbeitung seit {duration} ···'],
  ru: ['Обработка', 'Обработка в течение {duration} ···'],
  pt: ['Processando', 'Processando há {duration} ···'],
}

const exportCopy = {
  zh: ['正在准备当前会话日志和 Markdown 的 ZIP 文件。', '会话日志已保存', '已将 ZIP 文件保存到选择的位置。'],
  en: ['Preparing a ZIP of the current session log and Markdown.', 'Session log saved', 'The ZIP file was saved to the selected location.'],
  ja: ['現在のセッションログと Markdown の ZIP を準備しています。', 'セッションログを保存しました', '選択した場所に ZIP ファイルを保存しました。'],
  es: ['Preparando un ZIP del registro y Markdown de la sesión actual.', 'Registro de sesión guardado', 'El archivo ZIP se guardó en la ubicación seleccionada.'],
  fr: ['Préparation du ZIP du journal et du Markdown de la session actuelle.', 'Journal de session enregistré', 'Le fichier ZIP a été enregistré à l’emplacement choisi.'],
  de: ['ZIP mit dem aktuellen Sitzungsprotokoll und Markdown wird vorbereitet.', 'Sitzungsprotokoll gespeichert', 'Die ZIP-Datei wurde am gewählten Ort gespeichert.'],
  ru: ['Подготовка ZIP с журналом текущего сеанса и Markdown.', 'Журнал сеанса сохранён', 'ZIP-файл сохранён в выбранном месте.'],
  pt: ['Preparando um ZIP do registro e Markdown da sessão atual.', 'Registro da sessão salvo', 'O arquivo ZIP foi salvo no local selecionado.'],
}

export function isProductLocale(file) {
  return /\/client\/(?:office\/)?(?:guide-)?locales?\.ts$/.test(file)
    || /\/locale\/src\/locales\/(?:en|zh|ja|es|fr|de|ru|pt)\.ts$/.test(file)
}

export function productLocale(file, source) {
  if (!isProductLocale(file)) return source
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const edits = []
  function visit(node) {
    if (ts.isStringLiteralLike(node) && ((ts.isPropertyAssignment(node.parent) && node.parent.initializer === node)
      || ts.isArrayLiteralExpression(node.parent))) {
      let owner = node.parent
      while (owner && !ts.isVariableDeclaration(owner)) owner = owner.parent
      const name = owner?.name.getText(ast) ?? ''
      const language = name.replace(/^guide/, '').toLowerCase()
      const words = copy[language]
      const key = ts.isPropertyAssignment(node.parent) ? node.parent.name.text : undefined
      let value = node.text
      // The product hero is a practical composer landing, not upstream's branded preview splash.
      if (key === 'hero.headline' || key === 'hero.preview') value = ''
      if (words) {
        if (key === 'deepSeekAccount' || key === 'provider.account') value = words[0]
        if (file.includes('/ui-settings-models/')) {
          if (key === 'keyHelp') value = words[1]
          if (key === 'welcomeBody' || key === 'onboardingDescription') value = words[2]
          if (key === 'deepSeekBaseUrl') value = 'https://api.commandcode.ai/provider/v1'
        }
        if (key === 'error.sessionInUse') value = words[3]
        if (key === 'message.failure.accountSignedOut' || key === 'message.failure.accountSignInRequired') value = words[4]
        if (file.includes('/office/') && key === 'unavailable') value = words[5]
        if (file.includes('/ui-chat/')) {
          if (key === 'chat.deepDiving') value = runningCopy[language][0]
          if (key === 'chat.deepDivingFor') value = runningCopy[language][1]
        }
        if (file.includes('/session-log-export/')) {
          if (key === 'dialog.preparingDescription') value = exportCopy[language][0]
          if (key === 'dialog.successTitle') value = exportCopy[language][1]
          if (key === 'dialog.successDescription') value = exportCopy[language][2]
        }
      }
      if (key === 'brand.localBuild') value = 'McuStudio Harness'
      value = value.replace(/DeepSeek Harness|Agent Desktop|\bDSH\b|\bdsh web\b/g, 'McuStudio Harness')
      if (value !== node.text) edits.push({ start: node.getStart(ast), end: node.end, value: JSON.stringify(value) })
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  for (const edit of edits.reverse()) source = source.slice(0, edit.start) + edit.value + source.slice(edit.end)
  return source
}
