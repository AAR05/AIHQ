/**
 * Provider catalogue.
 *
 * Everything the command centre can talk to is described here as data:
 * local runtimes, cloud endpoints (all OpenAI-compatible) and CLI agents
 * that reuse the login they already have on this machine.
 */

export const LOCAL_PRESETS = [
  {
    key: 'lmstudio',
    name: 'LM Studio',
    type: 'openai',
    baseUrl: 'http://127.0.0.1:1234/v1',
    keyless: true,
    hint: 'LM Studio → Developer tab → Start Server',
  },
  {
    key: 'ollama',
    name: 'Ollama',
    type: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    keyless: true,
    hint: 'Run `ollama serve`',
  },
  {
    key: 'jan',
    name: 'Jan',
    type: 'openai',
    baseUrl: 'http://127.0.0.1:1337/v1',
    keyless: true,
    hint: 'Jan → Local API server',
  },
  {
    key: 'llamacpp',
    name: 'llama.cpp server',
    type: 'openai',
    baseUrl: 'http://127.0.0.1:8080/v1',
    keyless: true,
    hint: 'llama-server -m model.gguf --port 8080',
  },
  {
    key: 'localai',
    name: 'LocalAI',
    type: 'openai',
    baseUrl: 'http://127.0.0.1:8080/v1',
    keyless: true,
    hint: 'local-ai run',
  },
  {
    key: 'vllm',
    name: 'vLLM',
    type: 'openai',
    baseUrl: 'http://127.0.0.1:8000/v1',
    keyless: true,
    hint: 'vllm serve <model>',
  },
  {
    key: 'gpt4all',
    name: 'GPT4All',
    type: 'openai',
    baseUrl: 'http://127.0.0.1:4891/v1',
    keyless: true,
    hint: 'GPT4All → Settings → Local API',
  },
  {
    key: 'textgenwebui',
    name: 'Text Gen WebUI',
    type: 'openai',
    baseUrl: 'http://127.0.0.1:5000/v1',
    keyless: true,
    hint: 'Start with --api',
  },
];

export const CLOUD_PRESETS = [
  {
    key: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    env: 'OPENROUTER_API_KEY',
    keyUrl: 'https://openrouter.ai/keys',
    note: 'One key, 300+ models from every vendor',
    recommended: true,
  },
  {
    key: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    env: 'OPENAI_API_KEY',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    key: 'anthropic',
    name: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    env: 'ANTHROPIC_API_KEY',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    note: 'Uses their OpenAI-compatible endpoint',
  },
  {
    key: 'google',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    env: 'GEMINI_API_KEY',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    key: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    env: 'GROQ_API_KEY',
    keyUrl: 'https://console.groq.com/keys',
  },
  {
    key: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    env: 'DEEPSEEK_API_KEY',
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    key: 'mistral',
    name: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    env: 'MISTRAL_API_KEY',
    keyUrl: 'https://console.mistral.ai/api-keys',
  },
  {
    key: 'together',
    name: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    env: 'TOGETHER_API_KEY',
    keyUrl: 'https://api.together.ai/settings/api-keys',
  },
  {
    key: 'xai',
    name: 'xAI Grok',
    baseUrl: 'https://api.x.ai/v1',
    env: 'XAI_API_KEY',
    keyUrl: 'https://console.x.ai',
  },
  {
    key: 'cerebras',
    name: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    env: 'CEREBRAS_API_KEY',
    keyUrl: 'https://cloud.cerebras.ai',
  },
  {
    key: 'fireworks',
    name: 'Fireworks',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    env: 'FIREWORKS_API_KEY',
    keyUrl: 'https://fireworks.ai/account/api-keys',
  },
  {
    key: 'perplexity',
    name: 'Perplexity',
    baseUrl: 'https://api.perplexity.ai',
    env: 'PERPLEXITY_API_KEY',
    keyUrl: 'https://www.perplexity.ai/settings/api',
  },
  {
    key: 'freebuff',
    name: 'Freebuff API',
    baseUrl: 'https://freebuff.com/api/v1/paid',
    env: 'FREEBUFF_API_KEY',
    keyUrl: 'https://freebuff.com/account/api',
  },
];

/**
 * CLI agents. These never need an API key: they reuse the account the
 * tool is already signed into on this machine.
 */
export const CLI_PRESETS = [
  {
    key: 'claude-code',
    name: 'Claude Code',
    type: 'cli',
    command: 'claude',
    args: ['-p', '--output-format', 'text'],
    promptVia: 'stdin',
    note: 'Reuses your `claude` login',
  },
  {
    key: 'codex',
    name: 'Codex CLI',
    type: 'cli',
    command: 'codex',
    args: ['exec', '--json', '--skip-git-repo-check', '-'],
    format: 'codex',
    promptVia: 'stdin',
    note: 'Reuses your `codex` login',
  },
  {
    key: 'gemini-cli',
    name: 'Gemini CLI',
    type: 'cli',
    command: 'gemini',
    args: ['-p', '{prompt}'],
    promptVia: 'arg',
    note: 'Reuses your Google login',
  },
  {
    key: 'opencode',
    name: 'OpenCode',
    type: 'cli',
    command: 'opencode',
    args: ['run', '{prompt}'],
    promptVia: 'arg',
    note: 'Reuses your provider config',
  },
  {
    key: 'cursor-agent',
    name: 'Cursor Agent',
    type: 'cli',
    command: 'cursor-agent',
    args: ['-p', '{prompt}'],
    promptVia: 'arg',
    note: 'Reuses your Cursor login',
  },
  {
    key: 'aider',
    name: 'Aider',
    type: 'cli',
    command: 'aider',
    args: ['--message', '{prompt}', '--yes-always', '--no-auto-commits', '--no-check-update'],
    promptVia: 'arg',
    note: 'Codes in the working folder',
  },
  {
    key: 'qwen',
    name: 'Qwen Code',
    type: 'cli',
    command: 'qwen',
    args: ['-p', '{prompt}'],
    promptVia: 'arg',
    note: 'Reuses your Qwen login',
  },
];

export const CUSTOM_CLI_TEMPLATE = {
  key: 'custom-cli',
  name: 'Custom CLI',
  type: 'cli',
  command: '',
  args: ['-p', '{prompt}'],
  promptVia: 'arg',
  note: 'Any agent CLI on your PATH',
};
export function allPresets() {
  return [
    ...LOCAL_PRESETS.map((p) => ({ ...p, category: 'local' })),
    ...CLI_PRESETS.map((p) => ({ ...p, category: 'cli' })),
    ...CLOUD_PRESETS.map((p) => ({ ...p, category: 'cloud' })),
  ];
}

export function findPreset(key) {
  return allPresets().find((p) => p.key === key) || null;
}

/** Remove secrets before anything is sent to the browser. */
export function publicIntegration(integration) {
  const { apiKey, ...rest } = integration;
  return {
    ...rest,
    hasKey: Boolean(apiKey),
    keyHint: apiKey ? `••••${String(apiKey).slice(-4)}` : '',
  };
}
