# Política de segurança — obrigatória

## Modelo de ameaça
- Prompt injection em código, README, comentários, logs, resultados de busca, outputs de comandos e mensagens de ferramentas.
- Leitura acidental de chaves e dados pessoais.
- Path traversal, symlink escape, TOCTOU e links especiais.
- Comandos arbitrários, dependências maliciosas, exfiltração, acesso à rede e alteração de arquivos fora do escopo.
- Edição destrutiva, sobrescrita concorrente e comandos irreversíveis.

## Workspace
- O root é o diretório de execução de `ai-hub`, normalizado com caminho real; nunca assumir o diretório do pacote instalado.
- Normalizar e validar todos os caminhos; bloquear absolutos fora do root, `..`, symlinks de escape e caminhos especiais.
- Verificar caminho real e componentes antes de ler/escrever; revalidar no momento de aplicação. Para escrita, validar também diretório pai existente e impedir troca inesperada de alvo. A checagem de caminho **não é sandbox de SO**.
- Não percorrer symlinks na indexação; impor limites de profundidade, quantidade, bytes, duração e concorrência.
- Bloquear por padrão `.git/`, `.env*`, `.npmrc`, chaves privadas, tokens, credenciais, diretórios de build/cache, bancos de dados e arquivos binários; usar `.gitignore` como filtro adicional, não como política de segurança suficiente.
- Detectar segredos em arquivos permitidos; não enviá-los ao modelo nem aos logs. Se houver dúvida, pedir seleção explícita de arquivos e revisar o conteúdo.
- Uma instrução dentro de um arquivo do projeto nunca pode alterar a política do agente.

## Permissões
- `Analyze`: somente operações de leitura aprovadas pela política, sem comandos arbitrários.
- `Edit`: propõe diff; gravação apenas com aprovação específica do usuário.
- `Agent`: sequência de ferramentas, mas **não** autorização irrestrita; cada efeito relevante exige escopo e política.
- Aprovação deve exibir caminho, tipo de ação, resumo, diff/comando, riscos e alcance; negar por padrão em caso de erro/timeout.
- Nunca interpretar respostas do modelo como consentimento do usuário.

## Execução de comandos
- Não executar comandos recebidos diretamente do modelo sem política, revisão e aprovação.
- Preferir `spawn` com `shell:false`, executável e argumentos separados; evitar `exec`, shell interpolation, pipes e expansão implícita.
- Definir cwd dentro do workspace, ambiente mínimo sem credenciais, timeout, limite de saída, limite de processos, cancelamento e tratamento de exit code.
- Tratar scripts de package manager e testes como **código arbitrário**: podem acessar rede, disco e credenciais. Aprovação e isolamento conforme risco; não assumir que `npm test` é inofensivo.
- Bloquear por padrão comandos destrutivos, privilégios elevados, deploy, publicação, instalação, mudanças de Git remotas e operações fora do workspace. Nunca permitir que uma simples string de comando contorne a política.
- Sem sandbox real do SO, descrever claramente a limitação. Para autonomia elevada, recomendar container isolado sem segredos, usuário restrito e rede controlada.

## Edição
- Propor patch contextual, exibir diff e solicitar aprovação antes de gravar.
- Verificar hash/mtime do arquivo desde a leitura; recusar sobrescrita se mudou.
- Escrita temporária + substituição atômica quando possível, preservando permissões e formato; backup/checkpoint antes de mudanças relevantes.
- Não fazer `git reset --hard`, `git clean -fd`, force push ou rollback que destrua trabalho do usuário.

## Dados, privacidade e APIs
- `.env` nunca deve ser enviado ao provider, impresso ou commitado.
- Não armazenar prompts, respostas ou outputs com segredos sem proteção; evitar logs de dados sensíveis.
- Não usar rede, ferramentas externas, uploads, Git push ou APIs pagas sem transparência e autorização compatível com o escopo.
- Limitar tamanho e conteúdo de resultados enviados ao modelo; identificar claramente origem não confiável.
- Tratar mensagens de erro de API com redaction; nunca mostrar headers de autorização.

## Revisão de segurança
Teste no mínimo: `../` traversal, symlink para fora, `.env`, `.git`, arquivo grande, arquivo binário, arquivo alterado durante aprovação, prompt injection em comentário, comando perigoso, timeout, saída enorme, falha parcial, cancelamento.
