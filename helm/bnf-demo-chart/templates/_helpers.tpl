{{/*
Expand the name of the chart.
*/}}
{{- define "bnf-demo.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "bnf-demo.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Chart name and version for the chart label.
*/}}
{{- define "bnf-demo.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels
*/}}
{{- define "bnf-demo.labels" -}}
helm.sh/chart: {{ include "bnf-demo.chart" . }}
{{ include "bnf-demo.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Selector labels
*/}}
{{- define "bnf-demo.selectorLabels" -}}
app.kubernetes.io/name: {{ include "bnf-demo.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/*
In-cluster DNS name of the app Service. Used both as the worker's progress
callback host (WORKER_CALLBACK_BASE_URL / APP_BASE_URL) and nowhere else —
keep the two in lock-step so the worker's callback host allow-list passes.
Port 80 is the http default, so it is intentionally omitted from the URL.
*/}}
{{- define "bnf-demo.appInternalUrl" -}}
{{- printf "http://%s.%s.svc.cluster.local" (include "bnf-demo.fullname" .) .Values.namespace }}
{{- end }}

{{/*
In-cluster DNS name of the worker HTTP API (app → worker job submit).
*/}}
{{- define "bnf-demo.workerInternalUrl" -}}
{{- printf "http://%s-worker.%s.svc.cluster.local:%d" (include "bnf-demo.fullname" .) .Values.namespace (int .Values.worker.service.port) }}
{{- end }}

{{/*
In-cluster DNS name of the BnF broker (app resolver + worker → broker /fetch).
The broker is the SINGLE egress chokepoint for all BnF traffic; both the app
and the worker point BNF_BROKER_URL here so the shared rate caps are honoured.
*/}}
{{- define "bnf-demo.brokerInternalUrl" -}}
{{- printf "http://%s-broker.%s.svc.cluster.local:%d" (include "bnf-demo.fullname" .) .Values.namespace (int .Values.broker.service.port) }}
{{- end }}

{{/*
A numeric chart value: a YAML number, or a string holding one (`--set-string`,
a quoted "60000"), returned as text for float64/int64. Anything else fails the
render, naming the value and what it must be.
Usage: {{ include "bnf-demo.numberValue" (dict "value" $v "name" "replicaCount" "what" "a whole number >= 1") }}
*/}}
{{- define "bnf-demo.numberValue" -}}
{{- $v := .value -}}
{{- if or (kindIs "int" $v) (kindIs "int64" $v) (kindIs "float64" $v) -}}
{{- $v -}}
{{- else if and (kindIs "string" $v) (regexMatch "^-?[0-9]+(\\.[0-9]+)?$" (trim $v)) -}}
{{- trim $v -}}
{{- else -}}
{{- fail (printf "%s must be %s (got %q)" .name .what (toString $v)) -}}
{{- end -}}
{{- end -}}

{{/*
One replica's share of a BnF MCP per-minute rate (config.bnfMcpRate.<key>),
for the app-side limiter (lib/mcp/rate-limit.ts). The limiters live in process
memory, so each replica gets rate / replicaCount and the fleet stays under the
BnF quota. The value is REQUIRED (the app has no code default). Each failure
names its own cause: a rate that is not a whole number >= 1, a replica count
that is not a whole number >= 1, and — only for valid values — a share below
1/min (flooring it up to 1 would put the fleet over the quota, which is the
2026-09-30 incident).
Usage: {{ include "bnf-demo.bnfRateShare" (dict "root" . "key" "catalogueRpm") }}
*/}}
{{- define "bnf-demo.bnfRateShare" -}}
{{- $name := printf "config.bnfMcpRate.%s" .key -}}
{{- $what := "a whole number of requests per minute >= 1" -}}
{{- $raw := required (printf "%s is required" $name) (index .root.Values.config.bnfMcpRate .key) -}}
{{- $rate := float64 (include "bnf-demo.numberValue" (dict "value" $raw "name" $name "what" $what)) -}}
{{- if or (lt $rate 1.0) (ne $rate (floor $rate)) -}}
{{- fail (printf "%s must be %s (got %v)" $name $what $rate) -}}
{{- end -}}
{{- $replicasRaw := required "replicaCount is required" .root.Values.replicaCount -}}
{{- $replicas := float64 (include "bnf-demo.numberValue" (dict "value" $replicasRaw "name" "replicaCount" "what" "a whole number >= 1")) -}}
{{- if or (lt $replicas 1.0) (ne $replicas (floor $replicas)) -}}
{{- fail (printf "replicaCount must be a whole number >= 1 (got %v)" $replicas) -}}
{{- end -}}
{{- $share := div (int64 $rate) (int64 $replicas) -}}
{{- if lt (int64 $share) 1 -}}
{{- fail (printf "%s=%v split over %v replicas is below 1/min — lower replicaCount or move the limiter to a shared store" $name $rate $replicas) -}}
{{- end -}}
{{- $share -}}
{{- end -}}

{{/*
The app's BNF_MCP_RATES: one JSON object with each per-API rate already split
over the replicas (bnf-demo.bnfRateShare) and the wait budget
(bnf-demo.bnfMaxWaitMs), every value an integer. lib/env.ts parses it strictly.
*/}}
{{- define "bnf-demo.bnfMcpRatesJson" -}}
{{- $out := dict -}}
{{- range $key := list "globalRpm" "catalogueRpm" "gallicaSruRpm" "iiifRpm" "issuesRpm" "grapheRpm" -}}
{{- $_ := set $out $key (include "bnf-demo.bnfRateShare" (dict "root" $ "key" $key) | atoi) -}}
{{- end -}}
{{- $_ := set $out "maxWaitMs" (include "bnf-demo.bnfMaxWaitMs" . | atoi) -}}
{{- $out | toJson -}}
{{- end -}}

{{/*
config.bnfMcpRate.maxWaitMs, checked at render time against the app's boot
rule (lib/env.ts: an integer in 1..BNF_MCP_RATE_MAX_WAIT_MS_CEILING = 60000),
so a bad value fails `helm template` instead of crash-looping the pod. A
numeric string ("60000") is a number.
*/}}
{{- define "bnf-demo.bnfMaxWaitMs" -}}
{{- $what := "a whole number of milliseconds in 1..60000" -}}
{{- $raw := required "config.bnfMcpRate.maxWaitMs is required" .Values.config.bnfMcpRate.maxWaitMs -}}
{{- $wait := float64 (include "bnf-demo.numberValue" (dict "value" $raw "name" "config.bnfMcpRate.maxWaitMs" "what" $what)) -}}
{{- if or (lt $wait 1.0) (gt $wait 60000.0) (ne $wait (floor $wait)) -}}
{{- fail (printf "config.bnfMcpRate.maxWaitMs must be %s (got %v)" $what $wait) -}}
{{- end -}}
{{- int64 $wait -}}
{{- end -}}

{{/*
The BnF rate buckets of the ingestion subscription, as a JSON list (the broker's
BUCKET_NAMES, broker/src/plan.ts). Every one is REQUIRED in
broker.config.rates; a key that is not one of them fails the render (a typo
would otherwise leave its bucket unset and stop the broker at boot).
*/}}
{{- define "bnf-demo.rateBuckets" -}}
{{- list "global" "manifest" "external" "presentation" "image" "iiifLegacy" "catalogue" "gallicaSru" "grapheData" "datePeriodique" "documentTdm" | toJson -}}
{{- end -}}

{{/*
BNF_RATES: every rate bucket's {rpm, burst} as one JSON object of integers,
read by the broker (all buckets) and the worker (six, from which it derives
its gates). Each field
goes through bnf-demo.rateField, so a missing or malformed one fails the
render; validateRates checks the buckets and the quota margin.
*/}}
{{- define "bnf-demo.ratesJson" -}}
{{- $out := dict -}}
{{- range $b := include "bnf-demo.rateBuckets" . | fromJsonArray -}}
{{- $rpm := include "bnf-demo.rateField" (dict "root" $ "bucket" $b "field" "rpm") | atoi -}}
{{- $burst := include "bnf-demo.rateField" (dict "root" $ "bucket" $b "field" "burst") | atoi -}}
{{- $_ := set $out $b (dict "rpm" $rpm "burst" $burst) -}}
{{- end -}}
{{- $out | toJson -}}
{{- end -}}

{{/*
One field (quota, rpm or burst) of one rate bucket, REQUIRED and a whole
number >= 1 (a YAML number or a numeric string), rendered as an integer.
Usage: {{ include "bnf-demo.rateField" (dict "root" . "bucket" "image" "field" "rpm") }}
*/}}
{{- define "bnf-demo.rateField" -}}
{{- $rates := required "broker.config.rates is required (every BnF rate bucket is required config)" .root.Values.broker.config.rates -}}
{{- $bucket := required (printf "broker.config.rates.%s is required (every BnF rate bucket is required config)" .bucket) (get $rates .bucket) -}}
{{- $name := printf "broker.config.rates.%s.%s" .bucket .field -}}
{{- $what := "a whole number >= 1" -}}
{{- $raw := required (printf "%s is required" $name) (get $bucket .field) -}}
{{- $v := float64 (include "bnf-demo.numberValue" (dict "value" $raw "name" $name "what" $what)) -}}
{{- if or (lt $v 1.0) (ne $v (floor $v)) -}}
{{- fail (printf "%s must be %s (got %v)" $name $what $v) -}}
{{- end -}}
{{- int64 $v -}}
{{- end -}}

{{/*
Render-time check of broker.config.rates: only known buckets, all of them
present, and rpm + burst <= quota for each. BnF counts fixed clock-minute
windows and a token bucket can emit rpm + burst inside one, so a bucket over
that line can breach the quota in a single minute. Renders nothing; fails the
render with the bucket and the numbers. Included by both ConfigMaps that read
the rates (broker, worker).
*/}}
{{- define "bnf-demo.validateRates" -}}
{{- $names := include "bnf-demo.rateBuckets" . | fromJsonArray -}}
{{- $rates := required "broker.config.rates is required (every BnF rate bucket is required config)" .Values.broker.config.rates -}}
{{- range $key, $_ := $rates -}}
{{- if not (has $key $names) -}}
{{- fail (printf "broker.config.rates.%s is not a BnF rate bucket (known: %s)" $key (join ", " $names)) -}}
{{- end -}}
{{- end -}}
{{- range $b := $names -}}
{{- $quota := int64 (include "bnf-demo.rateField" (dict "root" $ "bucket" $b "field" "quota")) -}}
{{- $rpm := int64 (include "bnf-demo.rateField" (dict "root" $ "bucket" $b "field" "rpm")) -}}
{{- $burst := int64 (include "bnf-demo.rateField" (dict "root" $ "bucket" $b "field" "burst")) -}}
{{- if gt (add $rpm $burst) $quota -}}
{{- fail (printf "rates.%s: rpm+burst (%d) exceeds quota (%d)" $b (add $rpm $burst) $quota) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Where the app database lives — postgres.mode, REQUIRED:
  bundled  — the in-cluster StatefulSet (postgres-*.yaml), PVC-backed, no backup.
  external — a managed instance (postgres.external); no StatefulSet is rendered.
Any other value fails the render.
*/}}
{{- define "bnf-demo.postgresMode" -}}
{{- $mode := required "postgres.mode is required (bundled or external)" .Values.postgres.mode -}}
{{- if not (has $mode (list "bundled" "external")) -}}
{{- fail (printf "postgres.mode must be bundled or external (got %q)" $mode) -}}
{{- end -}}
{{- $mode -}}
{{- end -}}

{{/*
The Secret whose DATABASE_URL key the app and the worker read, in either mode:
the chart-generated one (postgres-secret.yaml) or the one external-secrets
builds from Scaleway (database-externalsecret.yaml).
*/}}
{{- define "bnf-demo.databaseSecretName" -}}
{{- if eq (include "bnf-demo.postgresMode" .) "external" -}}
{{- printf "%s-database" (include "bnf-demo.fullname" .) -}}
{{- else -}}
{{- printf "%s-postgres" (include "bnf-demo.fullname" .) -}}
{{- end -}}
{{- end -}}

{{/*
Host, port and user of the app database, for the worker's pg_isready gate.
External mode requires each of postgres.external.{host,port,username}.
*/}}
{{- define "bnf-demo.databaseHost" -}}
{{- if eq (include "bnf-demo.postgresMode" .) "external" -}}
{{- required "postgres.external.host is required in external mode" .Values.postgres.external.host -}}
{{- else -}}
{{- printf "%s-postgres.%s.svc.cluster.local" (include "bnf-demo.fullname" .) .Values.namespace -}}
{{- end -}}
{{- end -}}

{{- define "bnf-demo.databasePort" -}}
{{- if eq (include "bnf-demo.postgresMode" .) "external" -}}
{{- required "postgres.external.port is required in external mode" .Values.postgres.external.port -}}
{{- else -}}
{{- .Values.postgres.port -}}
{{- end -}}
{{- end -}}

{{- define "bnf-demo.databaseUser" -}}
{{- if eq (include "bnf-demo.postgresMode" .) "external" -}}
{{- required "postgres.external.username is required in external mode" .Values.postgres.external.username -}}
{{- else -}}
{{- .Values.postgres.username -}}
{{- end -}}
{{- end -}}

{{/*
Directory where external mode mounts the managed instance's CA (ca.pem). The
DATABASE_URL built in database-externalsecret.yaml points sslrootcert here.
*/}}
{{- define "bnf-demo.databaseCaDir" -}}
/etc/bnf-database
{{- end -}}

{{/*
The app's BNF_BILLING: one JSON object from config.billing, every key required
(lib/env.ts parses it strictly at boot). `required` cannot be used here: it
treats the boolean false as empty, and pushEnabled=false is a legitimate value.
A missing key fails the render naming it; types and ranges are checked here too
so a bad value fails `helm template` instead of crash-looping the pod.
*/}}
{{- define "bnf-demo.billingJson" -}}
{{- $cfg := .Values.config.billing | default dict -}}
{{- range $key := list "pushEnabled" "platformApiUrl" "pushStartHourUtc" "requestTimeoutMs" -}}
{{- if not (hasKey $cfg $key) -}}
{{- fail (printf "config.billing.%s is required" $key) -}}
{{- end -}}
{{- if kindIs "invalid" (get $cfg $key) -}}
{{- fail (printf "config.billing.%s is required (got null)" $key) -}}
{{- end -}}
{{- end -}}
{{- if not (kindIs "bool" $cfg.pushEnabled) -}}
{{- fail (printf "config.billing.pushEnabled must be true or false (got %v)" $cfg.pushEnabled) -}}
{{- end -}}
{{- if not (and (kindIs "string" $cfg.platformApiUrl) (hasPrefix "https://" $cfg.platformApiUrl)) -}}
{{- fail "config.billing.platformApiUrl must be an https:// URL" -}}
{{- end -}}
{{- $hour := float64 (include "bnf-demo.numberValue" (dict "value" $cfg.pushStartHourUtc "name" "config.billing.pushStartHourUtc" "what" "a whole number in 0..23")) -}}
{{- if or (lt $hour 0.0) (gt $hour 23.0) (ne $hour (floor $hour)) -}}
{{- fail (printf "config.billing.pushStartHourUtc must be a whole number in 0..23 (got %v)" $hour) -}}
{{- end -}}
{{- $timeout := float64 (include "bnf-demo.numberValue" (dict "value" $cfg.requestTimeoutMs "name" "config.billing.requestTimeoutMs" "what" "a whole number of milliseconds in 1..120000")) -}}
{{- if or (lt $timeout 1.0) (gt $timeout 120000.0) (ne $timeout (floor $timeout)) -}}
{{- fail (printf "config.billing.requestTimeoutMs must be a whole number of milliseconds in 1..120000 (got %v)" $timeout) -}}
{{- end -}}
{{- dict "pushEnabled" $cfg.pushEnabled "platformApiUrl" $cfg.platformApiUrl "pushStartHourUtc" (int64 $hour) "requestTimeoutMs" (int64 $timeout) | toJson -}}
{{- end -}}

{{/*
The app's BNF_MAIL: one JSON object, every key required (lib/mail/config.ts
parses it strictly). A missing or unknown key, or a sendTimeoutMs that is not a whole
number in 1..60000, fails `helm template` instead of the pod's boot check.
*/}}
{{- define "bnf-demo.bnfMailJson" -}}
{{- $m := required "config.mail is required" .Values.config.mail -}}
{{- $known := list "senderAddress" "senderName" "replyTo" "delegatedUser" "sendTimeoutMs" -}}
{{- range $key := keys $m | sortAlpha -}}
{{- if not (has $key $known) -}}
{{- fail (printf "config.mail.%s is not a known key (the app refuses unknown BNF_MAIL keys; known: %s)" $key (join ", " $known)) -}}
{{- end -}}
{{- end -}}
{{- $out := dict -}}
{{- range $key := list "senderAddress" "senderName" "replyTo" "delegatedUser" -}}
{{- $v := required (printf "config.mail.%s is required" $key) (index $m $key) -}}
{{- if not (kindIs "string" $v) -}}
{{- fail (printf "config.mail.%s must be a string (got %q)" $key (toString $v)) -}}
{{- end -}}
{{- $_ := set $out $key $v -}}
{{- end -}}
{{- $what := "a whole number of milliseconds in 1..60000" -}}
{{- $raw := required "config.mail.sendTimeoutMs is required" $m.sendTimeoutMs -}}
{{- $timeout := float64 (include "bnf-demo.numberValue" (dict "value" $raw "name" "config.mail.sendTimeoutMs" "what" $what)) -}}
{{- if or (lt $timeout 1.0) (gt $timeout 60000.0) (ne $timeout (floor $timeout)) -}}
{{- fail (printf "config.mail.sendTimeoutMs must be %s (got %v)" $what $timeout) -}}
{{- end -}}
{{- $_ := set $out "sendTimeoutMs" (int64 $timeout) -}}
{{- $out | toJson -}}
{{- end -}}

{{/*
The readiness route's database-ping bound in ms (app env READINESS_DB_TIMEOUT_MS).
A whole number in 1..10000 — the app refuses to boot on anything else
(READINESS_DB_TIMEOUT_MS_CEILING in lib/env.ts) — given as a YAML number or a
string holding one (`--set-string`), so a fractional 2000.5 fails the render
instead of crash-looping the pod, and it must stay below the readiness probe's
own timeout or kubelet gives up before the route can answer 503.
Returned as the integer's text.
*/}}
{{- define "bnf-demo.readinessDbTimeoutMs" -}}
{{- $what := "a whole number of milliseconds in 1..10000" -}}
{{- $raw := required "config.readinessDbTimeoutMs is required" .Values.config.readinessDbTimeoutMs -}}
{{- if not (or (kindIs "int" $raw) (kindIs "int64" $raw) (kindIs "float64" $raw) (and (kindIs "string" $raw) (regexMatch "^[0-9]+(\\.[0-9]+)?$" (trim $raw)))) -}}
{{- fail (printf "config.readinessDbTimeoutMs must be %s (got %q)" $what (toString $raw)) -}}
{{- end -}}
{{- $ms := float64 (toString $raw | trim) -}}
{{- if or (lt $ms 1.0) (gt $ms 10000.0) (ne $ms (floor $ms)) -}}
{{- fail (printf "config.readinessDbTimeoutMs must be %s (got %v)" $what $ms) -}}
{{- end -}}
{{- if ge (int64 $ms) (mul (int64 .Values.readinessProbe.timeoutSeconds) 1000) -}}
{{- fail "config.readinessDbTimeoutMs must be below readinessProbe.timeoutSeconds * 1000" -}}
{{- end -}}
{{- int64 $ms -}}
{{- end -}}
