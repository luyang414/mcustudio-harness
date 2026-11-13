/** Default route shared by the desktop Host configuration and the DSH settings adapter. */
export const commandGoModel = {
  providerId: 'command-go',
  modelId: 'deepseek/deepseek-v4.1-flash',
  contextWindow: 1_000_000,
  displayName: 'Command Go',
  api: 'openai-completions',
  baseUrl: 'https://api.commandcode.ai/provider/v1',
  credentialRef: 'COMMAND_GO_API_KEY',
} as const
