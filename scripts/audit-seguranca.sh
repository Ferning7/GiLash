#!/usr/bin/env bash
#
# audit-seguranca.sh — varredura estática de padrões perigosos no repositório.
#
# Uso:
#   ./audit-seguranca.sh                 # audita o diretório atual
#   ./audit-seguranca.sh ./src           # audita um caminho específico
#   ./audit-seguranca.sh --deps          # inclui auditoria de dependências
#   ./audit-seguranca.sh --fail-on=med   # define severidade que quebra o build
#   ./audit-seguranca.sh --quiet         # só o resumo final
#
# Saída: 0 = limpo (dentro do limite) | 1 = achados acima do limite
# Ignorar um falso positivo: comente `audit:ignore` na linha.
#
# É um detector heurístico: pega o que costuma vazar dado no mundo real.
# Não substitui code review, teste negativo de autorização nem SAST completo.

set -uo pipefail

TARGET="."
FAIL_ON="high"
RUN_DEPS=0
QUIET=0

for arg in "$@"; do
  case "$arg" in
    --deps)       RUN_DEPS=1 ;;
    --quiet)      QUIET=1 ;;
    --fail-on=*)  FAIL_ON="${arg#*=}" ;;
    -h|--help)    sed -n '3,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*)           echo "opção desconhecida: $arg" >&2; exit 2 ;;
    *)            TARGET="$arg" ;;
  esac
done

[ -d "$TARGET" ] || { echo "caminho inválido: $TARGET" >&2; exit 2; }

if [ -t 1 ]; then
  R=$'\033[31m'; Y=$'\033[33m'; B=$'\033[34m'; G=$'\033[32m'
  DIM=$'\033[2m'; BOLD=$'\033[1m'; N=$'\033[0m'
else
  R=""; Y=""; B=""; G=""; DIM=""; BOLD=""; N=""
fi

EXCLUDES=(
  --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=vendor
  # Específicos deste projeto:
  #   .wrangler  — bundle gerado pelo wrangler (código de terceiros, some no build)
  #   .claude    — worktree antiga e estado interno da ferramenta
  #   www        — bundle do Capacitor, do app parado
  --exclude-dir=.wrangler --exclude-dir=.claude --exclude-dir=www
  --exclude-dir=venv --exclude-dir=.venv --exclude-dir=env
  --exclude-dir=__pycache__ --exclude-dir=.mypy_cache --exclude-dir=.pytest_cache
  --exclude-dir=dist --exclude-dir=build --exclude-dir=.next --exclude-dir=out
  --exclude-dir=coverage --exclude-dir=target --exclude-dir=.terraform
  --exclude=*.min.js --exclude=*.min.css --exclude=*.map --exclude=*.lock
  --exclude=package-lock.json --exclude=yarn.lock --exclude=pnpm-lock.yaml
  --exclude=poetry.lock --exclude=Gemfile.lock --exclude=composer.lock
  --exclude=*.svg --exclude=*.snap
  --exclude=audit-seguranca.sh --exclude=regras-seguranca.md
)

C_CRIT=0; C_HIGH=0; C_MED=0; C_LOW=0
FINDINGS=""

# ─────────────────────────────────────────────────────────────────────────────
# Arquivo no .gitignore não sai da máquina: não é vazamento.
#
# Sem isso, .dev.vars e backend/.env — que EXISTEM e TÊM chave real, como
# devem — apareciam como 4 achados CRÍTICOS. Com falso positivo crítico
# fixo, ninguém volta a rodar a ferramenta.
#
# O que segue sendo crítico de verdade: segredo em arquivo RASTREADO,
# checado na seção de higiene do repositório mais abaixo.
# ─────────────────────────────────────────────────────────────────────────────
IGNORADOS_TMP=""
if git -C "$TARGET" rev-parse --git-dir >/dev/null 2>&1; then
  IGNORADOS_TMP="$(mktemp)"
  git -C "$TARGET" status --porcelain --ignored=matching 2>/dev/null \
    | sed -n 's|^!! ||p' > "$IGNORADOS_TMP" || true
  trap 'rm -f "$IGNORADOS_TMP"' EXIT
fi

# Remove das linhas de achado tudo que está sob caminho ignorado pelo git.
filtra_ignorados() {
  if [ -z "$IGNORADOS_TMP" ] || [ ! -s "$IGNORADOS_TMP" ]; then cat; return; fi
  local linha arquivo ignorar prefixo
  while IFS= read -r linha; do
    [ -z "$linha" ] && continue
    arquivo="${linha%%:*}"
    arquivo="${arquivo#./}"
    ignorar=0
    while IFS= read -r prefixo; do
      [ -z "$prefixo" ] && continue
      prefixo="${prefixo%/}"
      case "$arquivo" in "$prefixo"|"$prefixo"/*) ignorar=1; break ;; esac
    done < "$IGNORADOS_TMP"
    [ "$ignorar" -eq 0 ] && printf '%s\n' "$linha"
  done
}

emit() {
  local sev="$1" cat="$2" msg="$3" line="$4"
  local label color file lineno code
  case "$sev" in
    CRIT) label="CRÍTICO"; color="$R" ;;
    HIGH) label="ALTO   "; color="$Y" ;;
    MED)  label="MÉDIO  "; color="$B" ;;
    LOW)  label="BAIXO  "; color="$DIM" ;;
  esac
  file="${line%%:*}"
  local rest="${line#*:}"
  lineno="${rest%%:*}"
  code="${rest#*:}"
  code="$(printf '%s' "$code" | sed 's/^[[:space:]]*//' | cut -c1-110)"
  [ "$QUIET" -eq 1 ] && return 0
  printf '%s[%s]%s %s%-22s%s %s:%s\n' "$color" "$label" "$N" "$BOLD" "$cat" "$N" "$file" "$lineno"
  printf '   %s↳ %s%s\n' "$DIM" "$msg" "$N"
  printf '     %s%s%s\n\n' "$DIM" "$code" "$N"
}

# check SEV CATEGORIA REGEX MENSAGEM [REGEX_IGNORAR] [globs de --include...]
check() {
  local sev="$1" cat="$2" regex="$3" msg="$4" ignore="${5:-}"
  shift 5 2>/dev/null || shift $#
  local includes=("$@")
  local out

  out=$(grep -rEnI "${EXCLUDES[@]}" ${includes[@]+"${includes[@]}"} -e "$regex" "$TARGET" 2>/dev/null \
        | grep -v 'audit:ignore' | filtra_ignorados) || true
  [ -n "$ignore" ] && out=$(printf '%s\n' "$out" | grep -Ev "$ignore") || true
  [ -z "$out" ] && return 0

  while IFS= read -r line; do
    [ -z "$line" ] && continue
    case "$sev" in
      CRIT) C_CRIT=$((C_CRIT+1)) ;;
      HIGH) C_HIGH=$((C_HIGH+1)) ;;
      MED)  C_MED=$((C_MED+1))  ;;
      LOW)  C_LOW=$((C_LOW+1))  ;;
    esac
    emit "$sev" "$cat" "$msg" "$line"
  done <<< "$out"
}

note() {  # achado que não vem de grep (config, git, arquivo ausente)
  local sev="$1" cat="$2" msg="$3" ref="$4"
  case "$sev" in
    CRIT) C_CRIT=$((C_CRIT+1)) ;;
    HIGH) C_HIGH=$((C_HIGH+1)) ;;
    MED)  C_MED=$((C_MED+1))  ;;
    LOW)  C_LOW=$((C_LOW+1))  ;;
  esac
  emit "$sev" "$cat" "$msg" "$ref:0:—"
}

[ "$QUIET" -eq 0 ] && printf '\n%s== auditoria de segurança: %s ==%s\n\n' "$BOLD" "$TARGET" "$N"

# ─────────────────────────────────────────────────────────────────────────────
# 1. SQL INJECTION
# ─────────────────────────────────────────────────────────────────────────────
IGN_SQL='\$queryRaw`|sql`|\.md:|test_sql|# ok:'

check CRIT "sql-injection" \
  '(SELECT|INSERT +INTO|UPDATE |DELETE +FROM|WHERE |ORDER +BY|VALUES)[^;`]*\$\{' \
  'interpolação de template literal dentro de SQL — use query parametrizada ($1/?)' \
  "$IGN_SQL"

check CRIT "sql-injection" \
  '(execute|executemany|query|raw|text)[[:space:]]*\([[:space:]]*f["'"'"'][^"'"'"']*(SELECT|INSERT|UPDATE|DELETE|WHERE|VALUES)' \
  'f-string em SQL — passe os valores como parâmetros na tupla' \
  "$IGN_SQL"

check CRIT "sql-injection" \
  '["'"'"'][^"'"'"']*(SELECT|INSERT|UPDATE|DELETE|WHERE|VALUES)[^"'"'"']*["'"'"'][[:space:]]*(\+|%)[[:space:]]*[a-zA-Z_$]' \
  'concatenação/format de string em SQL — use bind de parâmetros' \
  "$IGN_SQL"

check CRIT "sql-injection" \
  '(queryRawUnsafe|executeRawUnsafe|\$queryUnsafe)' \
  'variante Unsafe do Prisma aceita SQL cru — troque por $queryRaw (tagged template)' ''

check CRIT "sql-injection" \
  '(mysqli_query|mysql_query|pg_query|->query|->exec)[[:space:]]*\(.*\$_(GET|POST|REQUEST|COOKIE)' \
  'input de request direto na query — use prepared statement (PDO com bindParam)' ''

check HIGH "sql-raw" \
  '(knex|db|sequelize|conn|connection)\.raw[[:space:]]*\(' \
  'query crua: confirme que nenhum valor de usuário entra sem bind' \
  '\.raw\(`[^$]*`\)'

check MED "sql-select-star" \
  '(SELECT|select)[[:space:]]+\*[[:space:]]+(FROM|from)' \
  'SELECT * expõe coluna nova automaticamente (hash, CPF, token) — liste as colunas' ''

# ─────────────────────────────────────────────────────────────────────────────
# 2. AUTORIZAÇÃO / IDOR
# ─────────────────────────────────────────────────────────────────────────────
check HIGH "idor-possivel" \
  '(findByPk|findById|findUnique|findOne)[[:space:]]*\([[:space:]]*\{?[[:space:]]*(where:[[:space:]]*\{[[:space:]]*)?id:?[[:space:]]*(req|request)\.(params|query|body)' \
  'busca por id do request sem escopo de dono/tenant no WHERE — risco de IDOR' ''

check HIGH "idor-possivel" \
  '(objects\.(get|filter)|get_object_or_404)[^)]*\b(pk|id)[[:space:]]*=[[:space:]]*[a-z_]*(id|pk)\b' \
  'confirme filtro por owner/tenant além do id (ex.: .filter(id=pk, org=request.user.org))' ''

check HIGH "mass-assignment" \
  '\.(update|create|save|insert)[[:space:]]*\([[:space:]]*(req|request)\.body[[:space:]]*\)' \
  'mass assignment: body cru no ORM permite forjar role/is_admin/saldo — use allowlist' ''

check HIGH "tenant-do-cliente" \
  '(tenant_?id|org_?id|company_?id|account_?id)[[:space:]]*[:=][[:space:]]*(req|request)\.(body|query|params)' \
  'escopo de tenant vindo do cliente permite ler outro tenant — pegue da sessão/token' ''

# ─────────────────────────────────────────────────────────────────────────────
# 3. SEGREDOS
# ─────────────────────────────────────────────────────────────────────────────
IGN_SEC='process\.env|import\.meta\.env|os\.environ|os\.getenv|getenv\(|Deno\.env|ENV\[|secrets\.|vault|CHANGE_?ME|changeme|your[-_]|placeholder|example\.com|xxxx|<[a-z]|\{\{|\$\{|REDACTED|dummy|fake|\.env\.example'

check CRIT "segredo-exposto" \
  'sk-ant-api[0-9]{2}-[A-Za-z0-9_-]{20,}' 'chave de API da Anthropic no código — rotacione agora' ''
check CRIT "segredo-exposto" \
  '(AKIA|ASIA)[0-9A-Z]{16}' 'access key da AWS no código — rotacione agora' ''
check CRIT "segredo-exposto" \
  '-----BEGIN[A-Z ]*PRIVATE KEY-----' 'chave privada commitada — rotacione o par de chaves' ''
check CRIT "segredo-exposto" \
  '(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|(sk|rk)_live_[0-9a-zA-Z]{20,})' \
  'token de provedor no código — revogue e mova para o gerenciador de segredos' ''
check CRIT "segredo-exposto" \
  'eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}' 'JWT hardcoded no código' ''

check HIGH "segredo-hardcoded" \
  '(password|passwd|senha|secret|secret_?key|api_?key|apikey|token|client_?secret|private_?key|db_?pass)["'"'"']?[[:space:]]*[:=][[:space:]]*["'"'"'][^"'"'"'{}$,[:space:]]{8,}["'"'"']' \
  'valor de segredo literal — leia de variável de ambiente e falhe se ausente' \
  "$IGN_SEC"

check HIGH "credencial-em-url" \
  '(postgres|postgresql|mysql|mongodb(\+srv)?|redis|amqp)://[^:/@[:space:]"'"'"']+:[^@[:space:]"'"'"']+@' \
  'connection string com usuário:senha embutidos' \
  "$IGN_SEC"

# ─────────────────────────────────────────────────────────────────────────────
# 4. CRIPTOGRAFIA E TOKENS
# ─────────────────────────────────────────────────────────────────────────────
check CRIT "hash-de-senha-fraco" \
  '(md5|sha1|sha256|sha512)[[:space:]]*\([^)]*(pass|senha|pwd|secret)' \
  'hash rápido para senha é quebrável em GPU — use Argon2id ou bcrypt(cost>=12)' ''

check CRIT "jwt-sem-verificacao" \
  '(verify_signature[[:space:]]*[:=][[:space:]]*(False|false)|jwt\.(decode|verify)[^)]*verify[[:space:]]*[:=][[:space:]]*(False|false)|algorithms?[[:space:]]*[:=][[:space:]]*\[?["'"'"']none|decode[^)]*options[^)]*verify_signature)' \
  'assinatura de JWT não verificada — qualquer um forja o token' ''

check HIGH "aleatoriedade-insegura" \
  '(token|otp|codigo|code|secret|nonce|salt|reset|session|apikey|api_key)[^;]{0,40}(Math\.random|random\.(random|randint|choice|randrange)|uniqid|rand\(\))' \
  'PRNG previsível para valor de segurança — use crypto.randomBytes / secrets.token_urlsafe' ''

check MED "hash-obsoleto" \
  '(hashlib\.(md5|sha1)|createHash\(["'"'"'](md5|sha1))' \
  'MD5/SHA1 — se for uso de segurança, troque; se for checksum, marque audit:ignore' \
  '(pass|senha|pwd|secret)'

check HIGH "crypto-fraca" \
  '(MODE_ECB|["'"'"']?aes-[0-9]{3}-ecb|DES\.new|RC4)' \
  'modo/cifra insegura — use AES-GCM ou libsodium/age' ''

check MED "comparacao-nao-constante" \
  'if.*(token|hmac|signature|assinatura|secret|otp).*(==|!==|===).*(token|hmac|signature|secret|otp|digest)' \
  'comparação de segredo vulnerável a timing attack — use timingSafeEqual/compare_digest' ''

# ─────────────────────────────────────────────────────────────────────────────
# 5. EXECUÇÃO DE CÓDIGO / COMANDO
# ─────────────────────────────────────────────────────────────────────────────
check CRIT "rce-shell" \
  '(shell[[:space:]]*=[[:space:]]*True|os\.system[[:space:]]*\(|os\.popen[[:space:]]*\(|commands\.getoutput)' \
  'execução via shell permite injeção de comando — use subprocess.run([...]) sem shell' ''

check CRIT "rce-eval" \
  '(^|[^.[:alnum:]_])(eval|new Function)[[:space:]]*\(' \
  'eval executa código arbitrário — remova ou substitua por parser explícito' \
  '\.eval\(|// *eval|literal_eval'

check HIGH "rce-exec" \
  '(child_process\.(exec|execSync)[[:space:]]*\(|require\(["'"'"']child_process)' \
  'exec interpreta shell — prefira spawn com array de argumentos' ''

check HIGH "desserializacao-insegura" \
  '(pickle\.loads?[[:space:]]*\(|cPickle|yaml\.load[[:space:]]*\(|unserialize[[:space:]]*\(|marshal\.loads)' \
  'desserialização de dado não confiável = RCE — use JSON ou yaml.safe_load' \
  'SafeLoader|safe_load'

check MED "desserializacao-insegura" \
  'yaml\.load[[:space:]]*\(' 'yaml.load sem SafeLoader executa objetos arbitrários' 'safe_load|SafeLoader'

# ─────────────────────────────────────────────────────────────────────────────
# 6. XSS
# ─────────────────────────────────────────────────────────────────────────────
check HIGH "xss" \
  '(dangerouslySetInnerHTML|\.innerHTML[[:space:]]*(\+)?=|\.outerHTML[[:space:]]*=|v-html|document\.write[[:space:]]*\()' \
  'HTML injetado sem escape — use textContent ou sanitize com DOMPurify' \
  'DOMPurify|sanitize'

check MED "xss-template" \
  '(\|[[:space:]]*safe|\{\{\{|autoescape[[:space:]]*(off|False)|mark_safe[[:space:]]*\(|\|raw\b)' \
  'escape desativado no template — confirme que o conteúdo não vem do usuário' ''

# ─────────────────────────────────────────────────────────────────────────────
# 7. PATH TRAVERSAL / SSRF / UPLOAD
# ─────────────────────────────────────────────────────────────────────────────
check HIGH "path-traversal" \
  '(open|readFile|readFileSync|createReadStream|sendFile|send_file|File\.read)[[:space:]]*\([^)]*(req\.|request\.|params|\.query|\.body|\$_(GET|POST))' \
  'caminho derivado de input — gere nome próprio e valide realpath dentro do diretório' ''

check HIGH "path-traversal" \
  '(path\.join|os\.path\.join)[[:space:]]*\([^)]*(req\.|request\.|\.params|\.query|\.body|filename)' \
  'join com nome de arquivo do usuário permite ../../ — normalize e valide o prefixo' ''

check HIGH "ssrf" \
  '(requests\.(get|post|put|delete|head)|axios\.(get|post|put|delete)|fetch|urlopen|HttpClient)[[:space:]]*\([[:space:]]*[a-zA-Z_.]*(url|uri|link|endpoint|target|host|webhook)' \
  'requisição para URL fornecida — use allowlist de domínio e bloqueie IP interno/metadata' \
  ':[0-9]+:[[:space:]]*(def |async def |function |export |it\(|test\()|BASE_URL|API_URL|process\.env|os\.environ'

check MED "upload-inseguro" \
  '(content_?type|mimetype|originalname|\.filename)[[:space:]]*(==|===|in|\.endsWith)' \
  'validação de upload por extensão/Content-Type é falsificável — cheque magic bytes' ''

# ─────────────────────────────────────────────────────────────────────────────
# 8. VAZAMENTO EM LOG E RESPOSTA
# ─────────────────────────────────────────────────────────────────────────────
check CRIT "vazamento-em-log" \
  '(console\.(log|info|debug|warn|error)|print[[:space:]]*\(|logger?\.(info|debug|warning|warn|error)|System\.out\.print)[^)]*(password|passwd|senha|token|secret|authorization|api_?key|cvv|cartao|card_?number|cpf|ssn)' \
  'segredo/PII em log — o log vai para terceiros; aplique redator central' ''

check HIGH "vazamento-em-log" \
  '(console\.(log|dir)|print[[:space:]]*\()[^)]*(req\.(body|headers)|request\.(body|headers)|\.cookies)' \
  'dump de body/headers loga credencial em texto claro' ''

check HIGH "stacktrace-na-resposta" \
  '(res\.(status\([0-9]+\))?\.?(send|json)|jsonify|JsonResponse|HttpResponse)[[:space:]]*\([^)]*(traceback|\.stack|format_exc|str\(e\)|err\.message|exception\.getMessage)' \
  'detalhe de exceção na resposta revela stack/estrutura interna — devolva mensagem genérica + trace_id' ''

check HIGH "objeto-inteiro-na-resposta" \
  '(res\.(json|send)|jsonify|JsonResponse)[[:space:]]*\([[:space:]]*(user|usuario|users|usuarios|account|conta|customer|cliente|employee)[[:space:]]*\)' \
  'entidade serializada direto pode carregar hash/CPF/token — passe por DTO com allowlist' ''

check MED "vazamento-de-modelo" \
  '(fields[[:space:]]*=[[:space:]]*["'"'"']__all__|exclude[[:space:]]*=[[:space:]]*\(\)|model_dump\(\)[[:space:]]*$)' \
  'serializer sem allowlist expõe todo campo novo do modelo' ''

# ─────────────────────────────────────────────────────────────────────────────
# 9. CONFIGURAÇÃO INSEGURA
# ─────────────────────────────────────────────────────────────────────────────
check CRIT "tls-desativado" \
  '(verify[[:space:]]*=[[:space:]]*False|rejectUnauthorized[[:space:]]*:[[:space:]]*false|NODE_TLS_REJECT_UNAUTHORIZED|InsecureSkipVerify[[:space:]]*:[[:space:]]*true|CURLOPT_SSL_VERIFYPEER[[:space:]]*,[[:space:]]*(false|0))' \
  'validação de certificado TLS desligada — habilita man-in-the-middle' ''

check HIGH "debug-em-producao" \
  '(DEBUG[[:space:]]*=[[:space:]]*True|debug[[:space:]]*=[[:space:]]*True|app\.run\([^)]*debug|FLASK_DEBUG[[:space:]]*=[[:space:]]*1|APP_DEBUG[[:space:]]*=[[:space:]]*true)' \
  'debug ligado expõe stack trace, variáveis e console interativo' ''

check HIGH "cors-permissivo" \
  '(Access-Control-Allow-Origin["'"'"']?[[:space:]]*[,:][[:space:]]*["'"'"']\*|origin[[:space:]]*:[[:space:]]*["'"'"']\*["'"'"']|allow_origins[[:space:]]*=[[:space:]]*\[["'"'"']\*|cors\(\)[[:space:]]*[,)]?$)' \
  'CORS liberado para qualquer origem — liste as origens; jamais junto com credentials:true' ''

check HIGH "host-permissivo" \
  '(ALLOWED_HOSTS[[:space:]]*=[[:space:]]*\[[[:space:]]*["'"'"']\*|allowed_hosts[[:space:]]*=[[:space:]]*\[["'"'"']\*)' \
  'ALLOWED_HOSTS coringa habilita host header injection' ''

check HIGH "csrf-desativado" \
  '(csrf_exempt|CSRF_ENABLED[[:space:]]*=[[:space:]]*False|csrf[[:space:]]*:[[:space:]]*false|csrfPrevention[[:space:]]*:[[:space:]]*false|WTF_CSRF_ENABLED[[:space:]]*=[[:space:]]*False)' \
  'proteção CSRF desligada em rota que muda estado' ''

check HIGH "cookie-inseguro" \
  '(httpOnly[[:space:]]*:[[:space:]]*false|secure[[:space:]]*:[[:space:]]*false|SESSION_COOKIE_HTTPONLY[[:space:]]*=[[:space:]]*False|SESSION_COOKIE_SECURE[[:space:]]*=[[:space:]]*False)' \
  'cookie de sessão legível por JS ou trafegando sem TLS' ''

check MED "cookie-samesite" \
  'sameSite[[:space:]]*:[[:space:]]*["'"'"']?none' 'SameSite=None exige justificativa e Secure' ''

check MED "bind-publico" \
  '(0\.0\.0\.0:(3306|5432|6379|27017|9200|5672|11211)|--bind[[:space:]]*0\.0\.0\.0)' \
  'porta de banco/cache exposta em todas as interfaces' ''

check MED "supressao-de-alerta" \
  '(# *nosec|# *noqa: *S[0-9]|eslint-disable.*security|@SuppressWarnings\("?security|// *nosemgrep)' \
  'alerta de segurança suprimido — justifique no código ou corrija' ''

check LOW "todo-de-seguranca" \
  '(TODO|FIXME|HACK|XXX).{0,60}(secur|seguran|auth|permiss|valida|sanitiz|injec|vaza|leak|token|senha)' \
  'pendência de segurança em aberto' ''

# ─────────────────────────────────────────────────────────────────────────────
# 10. INFRA / DOCKER / PERMISSÕES
# ─────────────────────────────────────────────────────────────────────────────
check HIGH "permissao-777" \
  'chmod[[:space:]]+(-R[[:space:]]+)?(777|666|a\+rwx)' 'permissão 777 dá escrita a qualquer processo' ''

if [ -f "$TARGET/Dockerfile" ]; then
  grep -qE '^[[:space:]]*USER[[:space:]]+' "$TARGET/Dockerfile" \
    || note MED "docker-root" "Dockerfile sem instrução USER — container roda como root" "$TARGET/Dockerfile"
  grep -qE '^[[:space:]]*FROM.*:latest' "$TARGET/Dockerfile" \
    && note LOW "docker-tag-latest" "FROM :latest torna o build não reproduzível — fixe versão/digest" "$TARGET/Dockerfile"
  grep -qE '^[[:space:]]*ENV[[:space:]]+[A-Z_]*(PASS|SECRET|TOKEN|KEY)' "$TARGET/Dockerfile" \
    && note HIGH "segredo-em-imagem" "segredo em ENV fica gravado nas camadas da imagem" "$TARGET/Dockerfile"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 11. HIGIENE DO REPOSITÓRIO
# ─────────────────────────────────────────────────────────────────────────────
if [ -d "$TARGET/.git" ] || git -C "$TARGET" rev-parse --git-dir >/dev/null 2>&1; then
  # .env.example é o modelo documentado, sem valor — não conta.
  tracked=$(git -C "$TARGET" ls-files 2>/dev/null \
    | grep -E '(^|/)(\.env($|\.)|.*\.(pem|key|p12|pfx|keystore)$|credentials\.json$|service-account.*\.json$|.*\.sqlite3?$)' \
    | grep -vE '(^|/)\.env\.(example|sample|template)$' || true)
  if [ -n "$tracked" ]; then
    while IFS= read -r f; do
      [ -z "$f" ] && continue
      note CRIT "segredo-versionado" "arquivo sensível rastreado pelo git — remova do histórico e ROTACIONE o segredo" "$f"
    done <<< "$tracked"
  fi
fi

if [ -f "$TARGET/.gitignore" ]; then
  grep -qE '(^|/)\.env' "$TARGET/.gitignore" \
    || note HIGH "gitignore-incompleto" ".env não está no .gitignore — um commit distraído vaza tudo" "$TARGET/.gitignore"
  grep -qE '\*\.(pem|key)' "$TARGET/.gitignore" \
    || note MED "gitignore-incompleto" "adicione *.pem, *.key, *.p12 ao .gitignore" "$TARGET/.gitignore"
else
  note HIGH "gitignore-ausente" "projeto sem .gitignore" "$TARGET"
fi

[ -f "$TARGET/package.json" ] && [ ! -f "$TARGET/package-lock.json" ] \
  && [ ! -f "$TARGET/yarn.lock" ] && [ ! -f "$TARGET/pnpm-lock.yaml" ] \
  && note MED "lockfile-ausente" "sem lockfile: build instala versão diferente e abre porta para supply chain" "$TARGET/package.json"

if [ -f "$TARGET/.env" ] && [ -f "$TARGET/.gitignore" ]; then
  grep -qE '(^|/)\.env' "$TARGET/.gitignore" \
    || note CRIT "env-exposto" ".env existe e NÃO está ignorado — risco imediato de commit" "$TARGET/.env"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 12. DEPENDÊNCIAS (--deps)
# ─────────────────────────────────────────────────────────────────────────────
if [ "$RUN_DEPS" -eq 1 ]; then
  [ "$QUIET" -eq 0 ] && printf '%s-- dependências --%s\n\n' "$BOLD" "$N"
  if [ -f "$TARGET/package.json" ] && command -v npm >/dev/null 2>&1; then
    (cd "$TARGET" && npm audit --audit-level=high 2>&1 | tail -20) || \
      note HIGH "dependencia-vulneravel" "npm audit reportou vulnerabilidade alta/crítica" "$TARGET/package.json"
  fi
  if command -v pip-audit >/dev/null 2>&1; then
    (cd "$TARGET" && pip-audit 2>&1 | tail -20) || \
      note HIGH "dependencia-vulneravel" "pip-audit reportou vulnerabilidade" "$TARGET"
  elif [ -f "$TARGET/requirements.txt" ]; then
    note LOW "ferramenta-ausente" "instale pip-audit para checar CVE nas dependências Python" "$TARGET/requirements.txt"
  fi
fi

# ─────────────────────────────────────────────────────────────────────────────
# RESUMO
# ─────────────────────────────────────────────────────────────────────────────
TOTAL=$((C_CRIT + C_HIGH + C_MED + C_LOW))
printf '%s────────────────────────────────────────────%s\n' "$BOLD" "$N"
printf '%sCRÍTICO%s %-4d  %sALTO%s %-4d  %sMÉDIO%s %-4d  %sBAIXO%s %-4d  total %d\n' \
  "$R" "$N" "$C_CRIT" "$Y" "$N" "$C_HIGH" "$B" "$N" "$C_MED" "$DIM" "$N" "$C_LOW" "$TOTAL"
printf '%s────────────────────────────────────────────%s\n' "$BOLD" "$N"

case "$FAIL_ON" in
  crit) LIMIT=$C_CRIT ;;
  high) LIMIT=$((C_CRIT + C_HIGH)) ;;
  med)  LIMIT=$((C_CRIT + C_HIGH + C_MED)) ;;
  *)    LIMIT=$TOTAL ;;
esac

if [ "$LIMIT" -gt 0 ]; then
  printf '%s✗ %d achado(s) no nível "%s" ou acima. Corrija antes do merge.%s\n\n' "$R" "$LIMIT" "$FAIL_ON" "$N"
  exit 1
fi

printf '%s✓ nenhum achado acima de "%s".%s\n' "$G" "$FAIL_ON" "$N"
printf '%s  Lembre: isto é análise de padrão. IDOR, falha de lógica de permissão e\n' "$DIM"
printf '  step-up auth ausente NÃO são detectáveis por grep — cubra com teste negativo.%s\n\n' "$N"
exit 0
