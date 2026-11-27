// Carregado antes dos testes (npm test). Os testes não dependem do terminal onde rodam: sem
// isto, um console sem Windows Terminal (como o runner do GitHub) cairia no modo ASCII.
// Vale também para a CLI que os testes de ponta a ponta abrem, que herda o ambiente.
process.env.AI_HUB_ASCII ??= "0";

// Chave do histórico fixa nos testes: sem ela, a CLI usaria o cofre do sistema (e gravaria uma
// chave de teste no chaveiro de quem roda os testes). history-key.test.ts testa os cofres.
process.env.AI_HUB_DB_KEY ??= "dGVzdGUtZGEtY2hhdmUtZG8taGlzdG9yaWNvLWFpaHU=";

// Modo de permissão fixo nos testes: um "livre" guardado nas preferências de quem roda os testes
// (ou exportado no shell) desligaria as travas que os testes de segurança conferem.
// permissions.test.ts testa os outros modos.
process.env.AI_HUB_PERMISSIONS = "perguntar";
