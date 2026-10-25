// Carregado antes dos testes (npm test). Os testes não dependem do terminal onde rodam: sem
// isto, um console sem Windows Terminal (como o runner do GitHub) cairia no modo ASCII.
// Vale também para a CLI que os testes de ponta a ponta abrem, que herda o ambiente.
process.env.AI_HUB_ASCII ??= "0";
