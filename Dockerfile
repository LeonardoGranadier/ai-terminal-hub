# Roda o ai-hub isolado da sua máquina: o container só enxerga o projeto montado em /work
# e o volume de dados. Nada da sua pasta pessoal (chaves SSH, outros projetos, credenciais
# de nuvem) fica acessível aos comandos que você aprovar. Veja "Uso em container" no README.
FROM node:22-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/ai-hub
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json .env.example ./
COPY src ./src
RUN npm run build && npm prune --omit=dev && npm link

# O projeto montado pertence ao usuário da máquina, não ao do container.
RUN git config --system --add safe.directory /work

# Conversas, consumo e /undo ficam no volume de dados. A pasta aceita qualquer uid
# (--user "$(id -u):$(id -g)"), com sticky bit como o /tmp: cada um só mexe nos próprios
# arquivos, e o .env continua com permissão 600.
RUN mkdir -p /home/node/.ai-hub \
  && chown node:node /home/node/.ai-hub \
  && chmod 1777 /home/node/.ai-hub

# Usuário sem privilégios (uid 1000), a menos que --user indique outro.
USER node
ENV AI_HUB_HOME=/home/node/.ai-hub
WORKDIR /work

ENTRYPOINT ["ai-hub"]
