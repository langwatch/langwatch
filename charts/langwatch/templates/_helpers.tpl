{{/* Our Label */}}
{{- define "langwatch.chart" }}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/* Common label set */}}
{{- define "langwatch.labels" }}
helm.sh/chart: {{ include "langwatch.chart" . }}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: langwatch
{{- end }}

{{/* Selector labels (must match .spec.selector and pod labels) */}}
{{- define "langwatch.selectorLabels" }}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/*
  Single primitive for chart-materialised Secret values. Every autogen
  site renders through this helper so a future "all secrets must be
  N-bit / FIPS / Vault-issued" change has one update site instead of
  several. Output: base64-encoded sha256(64-char alphanum), suitable
  for the .data block of a Secret manifest. Callers are responsible
  for idempotency (lookup-then-default) so the value only rolls when
  the existing Secret data is missing.
*/}}
{{- define "langwatch.autogenSecretValue" }}
{{- randAlphaNum 64 | sha256sum | b64enc }}
{{- end }}

{{/*
  Canonical name of the umbrella's app Secret. Resolves to:
    - secrets.existingSecret (operator-provided), else
    - autogen.secretNames.app (when explicitly set), else
    - "langwatch-app-secrets" (fixed default, matches the gateway
      subchart's static `secrets.existingSecretName` default so both
      pods land on the same Secret with zero operator config).
  Used by app/secrets.yaml, app/deployment.yaml, the gateway subchart
  bridge, the preflight Job, and NOTES.txt so every site agrees on the
  one Secret that holds credentialsEncryptionKey +
  nextAuthSecret + virtualKeyPepper + LW_GATEWAY_INTERNAL_SECRET +
  LW_GATEWAY_JWT_SECRET. this release collapsed the older split (separate
  langwatch-gateway-auth Secret) into this one because there was no
  operational reason to keep them apart and it doubled the
  pre-create-then-install ceremony for operator-managed deployments.

  Why fixed (not release-prefixed): Helm subchart values are literal
  YAML; the gateway subchart's secrets.existingSecretName has to be a
  static string. Picking a fixed name on the parent side means a
  default install works regardless of release name. Operators who
  override secrets.existingSecret OR autogen.secretNames.app must
  also set gateway.secrets.existingSecretName to match — the
  validateSecrets mismatch check below catches that.
*/}}
{{- define "langwatch.appSecretName" -}}
{{- .Values.secrets.existingSecret | default (.Values.autogen.secretNames.app | default "langwatch-app-secrets") -}}
{{- end -}}

{{/*
  LW_GATEWAY_BASE_URL and LW_GATEWAY_INTERNAL_URL env entries for the pods that
  talk to the gateway from inside the cluster (the app and the workers, which
  both resolve Langy's credentials). Renders nothing when there is no gateway.
  The app prefers INTERNAL_URL over gateway.publicUrl for its own and the
  Langy worker's calls; the public URL is only a fallback when it is unset.

  gateway.internalUrl wins for non-standard topologies (a gateway run outside
  this release, a service mesh address). Otherwise it is the Service this chart
  renders, whose name follows the release like the other sibling Services and
  whose port comes from the subchart's own value so the two cannot drift.
*/}}
{{- define "langwatch.gatewayBaseUrlEnv" -}}
{{- $gw := .Values.gateway | default dict }}
{{- $url := $gw.internalUrl | default "" }}
{{- if and (not $url) $gw.chartManaged }}
{{- $port := (($gw.service) | default dict).port | default 80 }}
{{- $url = printf "http://%s-gateway:%v" .Release.Name $port }}
{{- end }}
{{- if $url }}
- name: LW_GATEWAY_BASE_URL
  value: {{ $url | quote }}
- name: LW_GATEWAY_INTERNAL_URL
  value: {{ $url | quote }}
{{- end }}
{{- end -}}

{{/*
  GATEWAY_CONTROL_PLANE_URL env entry for the app: the address the chart's
  gateway dials to reach this control plane, computed the way the gateway
  subchart's ConfigMap computes it. The checkup compares it with the address
  the gateway reports, so an in-cluster address passes and another install
  fails. Renders nothing when the chart does not run the gateway.
*/}}
{{- define "langwatch.gatewayControlPlaneUrlEnv" -}}
{{- $gw := .Values.gateway | default dict }}
{{- if $gw.chartManaged }}
{{- $url := (($gw.controlPlane) | default dict).baseUrl | default (printf "http://%s-app:5560" .Release.Name) }}
- name: GATEWAY_CONTROL_PLANE_URL
  value: {{ $url | quote }}
{{- end }}
{{- end -}}

{{/*
  LANGY_WORKER_CALLBACK_URL env entry — the origin the Langy agent's workers dial
  back on: the relay frame push, the durable turn finalize, the session-key
  revoke, and the LANGWATCH_ENDPOINT the langwatch CLI uses for every tool call.

  Without it the app hands the worker its own PUBLIC base URL, which is the
  wrong address for a pod on the same cluster to use. At best the traffic
  leaves the cluster and comes back; at worst that hostname means something
  else entirely inside the pod, and every callback fails while the model calls
  keep succeeding — a turn that costs tokens, produces an answer, and then
  never delivers it.

  langyagent.controlPlane.callbackUrl overrides it for split topologies.
*/}}
{{- define "langwatch.langyCallbackUrlEnv" -}}
{{- $langy := (index .Values "langyagent") | default dict }}
{{- $cp := $langy.controlPlane | default dict }}
{{- $url := $cp.callbackUrl | default "" }}
{{- if not $url }}
{{- $port := ((.Values.app).service | default dict).port | default 5560 }}
{{- $url = printf "http://%s-app:%v" .Release.Name $port }}
{{- end }}
- name: LANGY_WORKER_CALLBACK_URL
  value: {{ $url | quote }}
{{- end -}}

{{/* Secret validation function */}}
{{- define "langwatch.validateSecrets" }}
{{- $errors := list }}
{{- $warnings := list }}

{{/* Check if autogen is disabled but no existing secret is provided */}}
{{- if not .Values.autogen.enabled }}
  {{- if empty .Values.secrets.existingSecret }}
    {{- $errors = append $errors "autogen is disabled but no existingSecret is provided. Either enable autogen or provide an existingSecret" }}
  {{- end }}
{{- end }}

{{/* Validate required secrets when using existingSecret */}}
{{- if .Values.secrets.existingSecret }}
  {{- if empty .Values.secrets.secretKeys.credentialsEncryptionKey }}
    {{- $warnings = append $warnings "secrets.secretKeys.credentialsEncryptionKey not specified, using default key 'credentialsEncryptionKey'" }}
  {{- end }}
{{- end }}

{{/* Validate app secrets configuration */}}
{{- if .Values.app.credentialsEncryptionKey.secretKeyRef.name }}
  {{- if empty .Values.app.credentialsEncryptionKey.secretKeyRef.key }}
    {{- $errors = append $errors "app.credentialsEncryptionKey.secretKeyRef.name is set but key is empty" }}
  {{- end }}
{{- else if empty .Values.app.credentialsEncryptionKey.value }}
  {{- if not .Values.autogen.enabled }}
    {{- if empty .Values.secrets.existingSecret }}
      {{- $errors = append $errors "app.credentialsEncryptionKey must have either value, secretKeyRef, or autogen must be enabled" }}
    {{- end }}
  {{- end }}
{{- end }}

{{/* Validate NextAuth secret */}}
{{- if .Values.app.nextAuth.secret.secretKeyRef.name }}
  {{- if empty .Values.app.nextAuth.secret.secretKeyRef.key }}
    {{- $errors = append $errors "app.nextAuth.secret.secretKeyRef.name is set but key is empty" }}
  {{- end }}
{{- else if empty .Values.app.nextAuth.secret.value }}
  {{- if not .Values.autogen.enabled }}
    {{- if empty .Values.secrets.existingSecret }}
      {{- $errors = append $errors "app.nextAuth.secret must have either value, secretKeyRef, or autogen must be enabled" }}
    {{- end }}
  {{- end }}
{{- end }}

{{/* Validate AI Gateway virtual-key pepper (control-plane only; never shared with gateway pod) */}}
{{- if .Values.app.virtualKeyPepper.secretKeyRef.name }}
  {{- if empty .Values.app.virtualKeyPepper.secretKeyRef.key }}
    {{- $errors = append $errors "app.virtualKeyPepper.secretKeyRef.name is set but key is empty" }}
  {{- end }}
{{- else if empty .Values.app.virtualKeyPepper.value }}
  {{- if not .Values.autogen.enabled }}
    {{- if empty .Values.secrets.existingSecret }}
      {{- $errors = append $errors "app.virtualKeyPepper must have either value, secretKeyRef, or autogen must be enabled" }}
    {{- end }}
  {{- end }}
{{- end }}

{{/* The previous credentials key is optional. Only a half-written secret
     reference is an error: it names a Secret but no key inside it. */}}
{{- $credsPrevious := (.Values.app.credentialsEncryptionKey).previous | default dict }}
{{- if and (($credsPrevious.secretKeyRef).name) (empty ($credsPrevious.secretKeyRef).key) }}
  {{- $errors = append $errors "app.credentialsEncryptionKey.previous.secretKeyRef.name is set but key is empty" }}
{{- end }}

{{/* Validate evaluators secrets */}}
{{- if .Values.app.evaluators.google.enabled }}
  {{- if .Values.app.evaluators.google.credentials.secretKeyRef.name }}
    {{- if empty .Values.app.evaluators.google.credentials.secretKeyRef.key }}
      {{- $errors = append $errors "app.evaluators.google.credentials.secretKeyRef.name is set but key is empty" }}
    {{- end }}
  {{- else if empty .Values.app.evaluators.google.credentials.value }}
    {{- $errors = append $errors "app.evaluators.google.enabled is true but credentials is not configured" }}
  {{- end }}
{{- end }}

{{/* Validate dataplane storage configuration for stored-objects.
     dataplane.enabled takes precedence over localFilesystem.enabled when
     both are set, so multi-replica is fine as long as dataplane is on.
     Hard-fail: localFilesystem is the active backend AND replicaCount > 1
     (pods don't share a local filesystem, so multi-pod with local-FS is
     guaranteed data loss). Operators who explicitly disable both
     (Neither dataplane.enabled nor localFilesystem.enabled) will fall back
     to the ephemeral writable container layer — fine for tests, lost on
     pod restart. */}}
{{- if and .Values.app.storedObjects.localFilesystem.enabled (not .Values.app.dataplane.enabled) }}
  {{- if gt (int .Values.app.replicaCount) 1 }}
    {{- $errors = append $errors "app.storedObjects.localFilesystem.enabled requires replicaCount=1 (pods don't share a local filesystem). Enable app.dataplane for multi-replica deployments." }}
  {{- end }}
  {{- /* Workers mount the SAME RWO PVC as the app, so they are bound by the
         same single-node constraint — guard workers.replicaCount too, else a
         multi-replica worker pool renders cleanly then crashloops on the volume.
         Only when workers are actually deployed: a disabled worker pool's
         leftover replicaCount must not fail the render. */}}
  {{- if and .Values.workers.enabled (gt (int .Values.workers.replicaCount) 1) }}
    {{- $errors = append $errors "app.storedObjects.localFilesystem.enabled requires workers.replicaCount=1 (workers share the app's local-filesystem PVC). Enable app.dataplane for multi-replica deployments." }}
  {{- end }}
{{- end }}

{{/* Validate dataset storage secrets */}}
{{- if .Values.app.dataplane.enabled }}
  {{/* A provider name outside this set silently configures NOTHING: no
       credentials are emitted, no validation runs, and the app falls through
       to whatever STORED_OBJECTS_BACKEND says — so a typo would look like a
       working install until the first write. Reject it here instead. */}}
  {{- if not (has .Values.app.dataplane.provider (list "awsS3" "azureBlob")) }}
    {{- $errors = append $errors (printf "app.dataplane.provider is %q — must be one of awsS3, azureBlob" .Values.app.dataplane.provider) }}
  {{- end }}
  {{/* Each legacy read flag belongs to exactly one migration direction. Set
       alongside the provider it "migrates away from", it is a no-op the
       operator almost certainly did not intend — reject rather than ignore. */}}
  {{- if and (eq .Values.app.dataplane.provider "azureBlob") .Values.app.dataplane.legacyAzureRead }}
    {{- $errors = append $errors "app.dataplane.legacyAzureRead is set but azureBlob is already the active provider — the flag is for keeping Azure reads alive AFTER moving writes to S3 (provider awsS3). Remove it." }}
  {{- end }}
  {{- if and (eq .Values.app.dataplane.provider "awsS3") .Values.app.dataplane.legacyS3ReadBucket }}
    {{- $errors = append $errors "app.dataplane.legacyS3ReadBucket is set but awsS3 is already the active provider — the flag is for keeping S3 reads alive AFTER moving writes to Azure (provider azureBlob). Remove it." }}
  {{- end }}
  {{- if eq .Values.app.dataplane.provider "awsS3" }}
    {{- if empty .Values.app.dataplane.bucket }}
      {{- $errors = append $errors "app.dataplane.provider is awsS3 but app.dataplane.bucket is empty — S3_BUCKET_NAME would render blank and every write would fall back to local storage" }}
    {{- end }}
    {{- if .Values.app.dataplane.providers.awsS3.endpoint.secretKeyRef.name }}
      {{- if empty .Values.app.dataplane.providers.awsS3.endpoint.secretKeyRef.key }}
        {{- $errors = append $errors "app.dataplane.providers.awsS3.endpoint.secretKeyRef.name is set but key is empty" }}
      {{- end }}
    {{- end }}
    
    {{- if .Values.app.dataplane.providers.awsS3.accessKeyId.secretKeyRef.name }}
      {{- if empty .Values.app.dataplane.providers.awsS3.accessKeyId.secretKeyRef.key }}
        {{- $errors = append $errors "app.dataplane.providers.awsS3.accessKeyId.secretKeyRef.name is set but key is empty" }}
      {{- end }}
    {{- end }}
    
    {{- if .Values.app.dataplane.providers.awsS3.secretAccessKey.secretKeyRef.name }}
      {{- if empty .Values.app.dataplane.providers.awsS3.secretAccessKey.secretKeyRef.key }}
        {{- $errors = append $errors "app.dataplane.providers.awsS3.secretAccessKey.secretKeyRef.name is set but key is empty" }}
      {{- end }}
    {{- end }}
    
    {{- if .Values.app.dataplane.providers.awsS3.keySalt.secretKeyRef.name }}
      {{- if empty .Values.app.dataplane.providers.awsS3.keySalt.secretKeyRef.key }}
        {{- $errors = append $errors "app.dataplane.providers.awsS3.keySalt.secretKeyRef.name is set but key is empty" }}
      {{- end }}
    {{- end }}
  {{- end }}

  {{/* Azure settings are validated whenever they are EMITTED — when azureBlob
       is the active provider OR when legacyAzureRead keeps them alive across an
       Azure->S3 migration. That is deliberately the same condition the env
       emission uses, because validating only the active-provider case let a
       migration install render green with authMode=workloadIdentity and no
       ServiceAccount: the pod then never received an injected token and every
       read of a historical azure-blob:// object failed at runtime instead of at
       deploy time. Validate exactly what you emit. */}}
  {{- if or (eq .Values.app.dataplane.provider "azureBlob") .Values.app.dataplane.legacyAzureRead }}
    {{- $azureWhy := ternary "app.dataplane.provider is azureBlob" "app.dataplane.legacyAzureRead is true" (eq .Values.app.dataplane.provider "azureBlob") }}
    {{- if .Values.app.dataplane.providers.azureBlob.accountName.secretKeyRef.name }}
      {{- if empty .Values.app.dataplane.providers.azureBlob.accountName.secretKeyRef.key }}
        {{- $errors = append $errors "app.dataplane.providers.azureBlob.accountName.secretKeyRef.name is set but key is empty" }}
      {{- end }}
    {{- else if empty .Values.app.dataplane.providers.azureBlob.accountName.value }}
      {{- $errors = append $errors (printf "%s but providers.azureBlob.accountName is not configured" $azureWhy) }}
    {{- end }}

    {{- $azureAuthMode := .Values.app.dataplane.providers.azureBlob.authMode | default "sharedKey" }}
    {{- if not (has $azureAuthMode (list "sharedKey" "workloadIdentity" "managedIdentity" "azureCli")) }}
      {{- $errors = append $errors (printf "app.dataplane.providers.azureBlob.authMode is %q — must be one of sharedKey, workloadIdentity, managedIdentity, azureCli" $azureAuthMode) }}
    {{- end }}
    {{/* The account key is required by, and only by, sharedKey auth. Under an
         identity mode it must be absent — a key that would be silently ignored
         is worse than no key, because the operator believes it is in use. */}}
    {{- if eq $azureAuthMode "sharedKey" }}
      {{- if .Values.app.dataplane.providers.azureBlob.accountKey.secretKeyRef.name }}
        {{- if empty .Values.app.dataplane.providers.azureBlob.accountKey.secretKeyRef.key }}
          {{- $errors = append $errors "app.dataplane.providers.azureBlob.accountKey.secretKeyRef.name is set but key is empty" }}
        {{- end }}
      {{- else if empty .Values.app.dataplane.providers.azureBlob.accountKey.value }}
        {{- $errors = append $errors (printf "%s with authMode sharedKey but providers.azureBlob.accountKey is not configured" $azureWhy) }}
      {{- end }}
    {{- else }}
      {{- if or .Values.app.dataplane.providers.azureBlob.accountKey.value .Values.app.dataplane.providers.azureBlob.accountKey.secretKeyRef.name }}
        {{- $errors = append $errors (printf "app.dataplane.providers.azureBlob.authMode is %q but providers.azureBlob.accountKey is also configured — remove the key, it would be ignored" $azureAuthMode) }}
      {{- end }}
      {{/* The app refuses a non-public endpoint in a token mode without a
           matching identity authority (it would otherwise ask the
           public-cloud issuer for a sovereign token). Mirror that here so a
           sovereign install fails at deploy time rather than on the first
           write, when the chart would otherwise have rendered green. */}}
      {{- $azureEndpoint := .Values.app.dataplane.providers.azureBlob.endpoint.value }}
      {{- $azureEndpointFromSecret := .Values.app.dataplane.providers.azureBlob.endpoint.secretKeyRef.name }}
      {{- $hasAuthority := or .Values.app.dataplane.providers.azureBlob.authorityHost.value .Values.app.dataplane.providers.azureBlob.authorityHost.secretKeyRef.name }}
      {{/* Hostnames are case-insensitive (the runtime check lowercases
           before comparing), so classify on the lowered value or a valid
           public endpoint written in uppercase gets rejected as sovereign. */}}
      {{- if and $azureEndpoint (not (contains ".blob.core.windows.net" (lower $azureEndpoint))) }}
        {{- if not $hasAuthority }}
          {{- $errors = append $errors (printf "app.dataplane.providers.azureBlob.endpoint is %q, which is not the Azure public cloud — a token-based authMode also requires providers.azureBlob.authorityHost so tokens are requested from the matching identity authority" $azureEndpoint) }}
        {{- end }}
      {{/* A secret-backed endpoint is checked as if it were sovereign. Helm
           cannot read the Secret, so the hostname is unknowable at render
           time and assuming "public cloud" is the one guess that fails
           silently — the deploy succeeds and the first storage call is
           refused. An install that IS on the public cloud does not need to
           set endpoint at all (it defaults), so requiring an authority
           alongside a secret-backed endpoint costs a correct configuration
           nothing and catches the sovereign one. */}}
      {{- else if and $azureEndpointFromSecret (not $hasAuthority) }}
        {{- $errors = append $errors "app.dataplane.providers.azureBlob.endpoint is supplied through a Secret, so the chart cannot tell whether it is the Azure public cloud — a token-based authMode therefore also requires providers.azureBlob.authorityHost. Set it to the identity authority matching that endpoint, or drop the endpoint override if this install is on the public cloud" }}
      {{- end }}
      {{- if eq $azureAuthMode "workloadIdentity" }}
        {{- if not (include "langwatch.serviceAccountName" .) }}
          {{- $errors = append $errors "azureBlob authMode workloadIdentity requires global.serviceAccount (create=true or name) so the Entra identity has a ServiceAccount to bind to" }}
        {{/* A ServiceAccount without the client-id annotation fails the same
             way as a pod without the webhook label, one layer down: the chart
             renders, the pods come up healthy, and the webhook has no identity
             to bind them to, so the first Blob operation fails claiming the
             cluster is misconfigured. Only enforceable when WE create the
             account — an account the operator names lives outside this chart
             and its annotations are not ours to read, so that path is a
             documented prerequisite instead. */}}
        {{- else if ((.Values.global).serviceAccount).create }}
          {{- $saAnnotations := ((.Values.global).serviceAccount).annotations | default dict }}
          {{- if not (index $saAnnotations "azure.workload.identity/client-id") }}
            {{- $errors = append $errors "azureBlob authMode workloadIdentity with global.serviceAccount.create=true also requires the annotation azure.workload.identity/client-id on global.serviceAccount.annotations — without it the admission webhook has no identity to bind the pods to and every storage operation fails at runtime" }}
          {{- end }}
        {{- end }}
      {{- end }}
    {{- end }}

    {{- if .Values.app.dataplane.providers.azureBlob.container.secretKeyRef.name }}
      {{- if empty .Values.app.dataplane.providers.azureBlob.container.secretKeyRef.key }}
        {{- $errors = append $errors "app.dataplane.providers.azureBlob.container.secretKeyRef.name is set but key is empty" }}
      {{- end }}
    {{- else if empty .Values.app.dataplane.providers.azureBlob.container.value }}
      {{- $errors = append $errors (printf "%s but providers.azureBlob.container is not configured" $azureWhy) }}
    {{- end }}
  {{- end }}
{{- end }}

{{/* Validate email provider secrets. Whether a gateway is configured at all is
     langwatch.emailProviderGuard's job; this only catches a half-written
     secret reference, which names a Secret but no key inside it. That reads as
     configured to the guard and resolves to nothing at the container, so
     without this it survives install and fails at the first send.

     Only the selected gateway is checked, since no other gateway's settings
     are rendered. */}}
{{- $emailSecretRefs := dict
      "sendgrid" (list (dict "path" "sendgrid.apiKey" "ref" .Values.app.email.providers.sendgrid.apiKey.secretKeyRef))
      "resend"   (list (dict "path" "resend.apiKey"   "ref" .Values.app.email.providers.resend.apiKey.secretKeyRef))
      "smtp"     (list (dict "path" "smtp.url"        "ref" .Values.app.email.providers.smtp.url.secretKeyRef)
                       (dict "path" "smtp.password"   "ref" .Values.app.email.providers.smtp.password.secretKeyRef)) }}
{{- range $field := (get $emailSecretRefs .Values.app.email.provider | default list) }}
  {{- if and $field.ref.name (empty $field.ref.key) }}
    {{- $errors = append $errors (printf "app.email.providers.%s.secretKeyRef.name is set but key is empty" $field.path) }}
  {{- end }}
{{- end }}

{{/* Validate NextAuth OAuth provider secrets */}}
{{- $oauthProviders := list "auth0" "azureAd" "claude" "cognito" "github" "gitlab" "google" "okta" "onelogin" "oidc" }}
{{- range $provider := $oauthProviders }}
  {{- $providerConfig := index $.Values.app.nextAuth.providers $provider }}
  {{- if $providerConfig }}
    {{- if $providerConfig.clientId.secretKeyRef.name }}
      {{- if not $providerConfig.clientId.secretKeyRef.key }}
        {{- $errors = append $errors (printf "app.nextAuth.providers.%s.clientId.secretKeyRef.name is set but key is empty" $provider) }}
      {{- end }}
    {{- end }}
    
    {{- if $providerConfig.clientSecret.secretKeyRef.name }}
      {{- if not $providerConfig.clientSecret.secretKeyRef.key }}
        {{- $errors = append $errors (printf "app.nextAuth.providers.%s.clientSecret.secretKeyRef.name is set but key is empty" $provider) }}
      {{- end }}
    {{- end }}
    
    {{- if and (has $provider (list "auth0" "cognito" "okta" "onelogin" "oidc")) $providerConfig.issuer }}
      {{- if $providerConfig.issuer.secretKeyRef.name }}
        {{- if not $providerConfig.issuer.secretKeyRef.key }}
          {{- $errors = append $errors (printf "app.nextAuth.providers.%s.issuer.secretKeyRef.name is set but key is empty" $provider) }}
        {{- end }}
      {{- end }}
    {{- end }}
    
    {{- if eq $provider "azureAd" }}
      {{- if $providerConfig.tenantId.secretKeyRef.name }}
        {{- if not $providerConfig.tenantId.secretKeyRef.key }}
          {{- $errors = append $errors "app.nextAuth.providers.azureAd.tenantId.secretKeyRef.name is set but key is empty" }}
        {{- end }}
      {{- end }}
    {{- end }}
  {{- end }}
{{- end }}

{{/* Validate telemetry secrets */}}
{{- if .Values.app.telemetry.metrics.enabled }}
  {{- if .Values.app.telemetry.metrics.apiKey.secretKeyRef.name }}
    {{- if empty .Values.app.telemetry.metrics.apiKey.secretKeyRef.key }}
      {{- $errors = append $errors "app.telemetry.metrics.apiKey.secretKeyRef.name is set but key is empty" }}
    {{- end }}
  {{- else if empty .Values.app.telemetry.metrics.apiKey.value }}
    {{- $errors = append $errors "app.telemetry.metrics.enabled is true but apiKey is not configured" }}
  {{- end }}
{{- end }}

{{/* Validate ClickHouse configuration */}}
{{- if not .Values.clickhouse.chartManaged }}
  {{- if .Values.clickhouse.external.url.secretKeyRef.name }}
    {{- if empty .Values.clickhouse.external.url.secretKeyRef.key }}
      {{- $errors = append $errors "clickhouse.external.url.secretKeyRef.name is set but key is empty" }}
    {{- end }}
  {{- else if empty .Values.clickhouse.external.url.value }}
    {{- $errors = append $errors "clickhouse.chartManaged is false but external.url is not configured" }}
  {{- end }}
{{- else }}
  {{- $chValues := .Values.clickhouse }}
  {{- $replicas := $chValues.replicas | int }}
  {{- if and (gt $replicas 1) (eq (mod $replicas 2) 0) }}
    {{- $errors = append $errors "clickhouse.replicas must be odd (1, 3, 5, 7) for Keeper quorum" }}
  {{- end }}
  {{/* Gate the chart-managed ClickHouse Secret on autogen.enabled, same shape
       as app-secrets / gateway-auth. When autogen=true the chart materialises
       it via per-key lookup-or-rand. When autogen=false the operator owns
       the Secret out-of-band and MUST set clickhouse.auth.existingSecret to a
       name different from the default <release>-clickhouse — the deployment's
       runtime CLICKHOUSE_URL composition only kicks in for the override path,
       so the default-named case requires the chart-managed url-secret to
       still render. */}}
  {{- $chSecretName := include "langwatch.clickhouse.secretName" . }}
  {{- $chDefaultName := include "langwatch.clickhouse.serviceName" . }}
  {{- if and (not .Values.autogen.enabled) (eq $chSecretName $chDefaultName) }}
    {{- $errors = append $errors (printf "clickhouse.chartManaged=true with autogen.enabled=false requires clickhouse.auth.existingSecret to be set to an operator-owned Secret name different from the default %q. The deployment composes CLICKHOUSE_URL at runtime from the password key when a custom name is used; with the default name the deployment expects the chart-rendered url key, which is gated off when autogen.enabled=false. Either set autogen.enabled=true OR override clickhouse.auth.existingSecret." $chDefaultName) }}
  {{- end }}
  {{- if or $chValues.cold.enabled $chValues.backup.enabled }}
    {{- if empty $chValues.objectStorage.bucket }}
      {{- $errors = append $errors "clickhouse.objectStorage.bucket is required when cold.enabled or backup.enabled" }}
    {{- end }}
  {{- end }}
{{- end }}


{{/* Chart-managed Redis and PostgreSQL generate their passwords only with
     autogen.enabled=true; with it off, templates/redis/secret.yaml and
     templates/postgresql/secret.yaml require an existingSecret or a password. */}}

{{- if not .Values.redis.chartManaged }}
  {{- if .Values.redis.external.connectionString.secretKeyRef.name }}
    {{- if empty .Values.redis.external.connectionString.secretKeyRef.key }}
      {{- $errors = append $errors "redis.external.connectionString.secretKeyRef.name is set but key is empty" }}
    {{- end }}
  {{- else if empty .Values.redis.external.connectionString.value }}
    {{- $errors = append $errors "redis.chartManaged is false but connectionString is not configured" }}
  {{- end }}
{{- end }}

{{- if not .Values.postgresql.chartManaged }}
  {{- if .Values.postgresql.external.connectionString.secretKeyRef.name }}
    {{- if empty .Values.postgresql.external.connectionString.secretKeyRef.key }}
      {{- $errors = append $errors "postgresql.external.connectionString.secretKeyRef.name is set but key is empty" }}
    {{- end }}
  {{- else if empty .Values.postgresql.external.connectionString.value }}
    {{- $errors = append $errors "postgresql.chartManaged is false but connectionString is not configured" }}
  {{- end }}
{{- end }}

{{- if not .Values.prometheus.chartManaged }}
  {{- if .Values.prometheus.external.existingSecret }}
    {{- if empty .Values.prometheus.external.secretKeys.host }}
      {{- $errors = append $errors "prometheus.external.existingSecret is set but secretKeys.host is not configured" }}
    {{- end }}
    {{- if empty .Values.prometheus.external.secretKeys.port }}
      {{- $errors = append $errors "prometheus.external.existingSecret is set but secretKeys.port is not configured" }}
    {{- end }}
  {{- end }}
  {{/* Prometheus is optional — no error when chartManaged=false and no external config */}}
{{- end }}

{{/* Validate AI Gateway secret wiring.

     this release collapsed the separate langwatch-gateway-auth Secret into
     the umbrella's app Secret: both langwatch-app and the gateway pod
     mount LW_GATEWAY_INTERNAL_SECRET + LW_GATEWAY_JWT_SECRET from the
     same Secret that holds credentialsEncryptionKey /
     nextAuthSecret / virtualKeyPepper. So the existing
     `autogen is disabled but no existingSecret is provided` check
     above already covers the gateway case — when chartManaged is on,
     the same Secret either materialises via autogen or the operator
     provides it via secrets.existingSecret.

     What we DO still validate: the umbrella's app deployment resolves
     the app-secret name dynamically via `langwatch.appSecretName`, but
     the gateway subchart can only receive a STATIC value via
     gateway.secrets.existingSecretName (Helm subchart values are
     literal YAML, not templated). When the operator overrides
     secrets.existingSecret OR autogen.secretNames.app (or runs with
     a non-default release name), they MUST also set
     gateway.secrets.existingSecretName to the same Secret name — else
     the app reads from one Secret and the gateway pod mounts another
     and both crashloop with CreateContainerConfigError.

     We do NOT validate gateway.otel.* auth here. The gateway subchart
     deployment template (charts/gateway/templates/deployment.yaml)
     intentionally does NOT inject GATEWAY_OTEL_DEFAULT_AUTH_TOKEN
     (forward-compat-only knob), so failing on absent values would
     tell operators to set knobs that do not actually authenticate
     the OTLP export. The mitigation for the postmortem's Bifrost
     recursion trigger is the chart default flipped to
     gateway.otel.endpoint="". Operators who opt back in plumb the
     header via gateway.extraEnvs (OTEL_OTLP_HEADERS) until the
     subchart wires the knobs natively. */}}
{{- $gw := .Values.gateway | default dict }}
{{- if $gw.chartManaged }}
  {{- $gwSecrets := $gw.secrets | default dict }}
  {{- $gwSecretName := $gwSecrets.existingSecretName | default "" }}
  {{- $appSecretName := include "langwatch.appSecretName" . }}
  {{- if ne $gwSecretName $appSecretName }}
    {{- $errors = append $errors (printf "gateway.secrets.existingSecretName (%q) must equal the app Secret name (%q). this release collapsed gateway-auth into the app Secret so both langwatch-app and the gateway pod mount the same Secret. Either drop the secrets.existingSecret / autogen.secretNames.app override to use the langwatch-app-secrets default, or set gateway.secrets.existingSecretName to %q so both pods agree." $gwSecretName $appSecretName $appSecretName) }}
  {{- end }}

  {{/* The gateway derives its route to the control plane as
       `<release>-app:5560` when nothing is set. The release half always
       matches, since the app Service is named after it. The port half is a
       constant the subchart cannot see past, so an app moved to another port
       would leave the gateway dialling a closed one — a install that comes up
       entirely healthy and then refuses every request that carries a virtual
       key. Stop instead, and name the value that fixes it. */}}
  {{- $gwBaseUrl := (($gw.controlPlane) | default dict).baseUrl | default "" }}
  {{- $appPort := ((.Values.app.service) | default dict).port | default 5560 }}
  {{- if and (not $gwBaseUrl) (ne (int $appPort) 5560) }}
    {{- $errors = append $errors (printf "app.service.port is %v, but the gateway works out where the control plane is on its own and can only assume the default port 5560. It would dial http://%s-app:5560 and get nothing, and the install would come up healthy while refusing every request that carries a virtual key. Set gateway.controlPlane.baseUrl to http://%s-app:%v." $appPort .Release.Name .Release.Name $appPort) }}
  {{- end }}
{{- end }}

{{/* Validate Langy agent secret wiring.

     Unlike the gateway, all three Langy consumers (app, workers, agent pod)
     read the SAME langyagent.secrets.* values, so they cannot disagree with
     each other and no name-match check is needed.

     What can still go wrong: the chart materialises LANGY_INTERNAL_SECRET
     into its own app Secret, which it only writes when autogen is on. An
     operator who brings their own Secret (autogen off, or a Secret managed by
     terraform / external-secrets) has to carry the key themselves, and the
     failure mode without this check is three pods in
     CreateContainerConfigError naming a key nothing told them to add.

     `lookup` returns empty during `helm template` and on a dry run, so this
     fires only against a real cluster, and only when the Secret is already
     there and demonstrably missing the key — never on a first install where
     it has yet to be created. */}}
{{/* The NLP service's own key faces the same collision as Langy's, from the
     other direction: langwatch_nlp.secrets.internalSecretKey names a key the
     chart writes into the app Secret unconditionally, so pointing it at
     nextAuthSecret or a gateway key emits that entry twice and the NLP value
     wins. The app would then authenticate sessions, or the gateway hop, with
     the NLP credential. Refuse, for the same reason the Langy check does:
     these credentials have separate blast radii on purpose. */}}
{{- $nlpKey := include "langwatch.nlpInternalSecretKey" . }}
{{- $nlpReserved := list "credentialsEncryptionKey" "nextAuthSecret" "virtualKeyPepper" }}
{{- if (.Values.gateway).chartManaged }}
  {{- $nlpReserved = concat $nlpReserved (list (include "langwatch.gatewayInternalSecretKey" .) (include "langwatch.gatewayJwtSecretKey" .)) }}
{{- end }}
{{- if has $nlpKey $nlpReserved }}
  {{- $errors = append $errors (printf "langwatch_nlp.secrets.internalSecretKey is %q, which is already a key of the app Secret. The NLP credential would overwrite that one. Pick a distinct key name; the default is LANGWATCH_NLP_INTERNAL_SECRET." $nlpKey) }}
{{- end }}
{{- $langy := (index .Values "langyagent") | default dict }}
{{- if $langy.chartManaged }}
  {{- $langySecrets := $langy.secrets | default dict }}
  {{- $langySecretName := $langySecrets.existingSecretName | default (include "langwatch.appSecretName" .) }}
  {{- $langyKey := $langySecrets.internalSecretKey | default "LANGY_INTERNAL_SECRET" }}
  {{/* Subchart values are literal YAML, so langyagent.secrets.existingSecretName
       is a static string while the app Secret's name resolves dynamically. An
       operator who renames the app Secret and leaves this at its stock default
       sends all three pods to a Secret that no longer exists. Pointing Langy at
       a genuinely different Secret stays legitimate (external-secrets,
       terraform); only the untouched default is treated as an oversight. */}}
  {{- $appSecretName := include "langwatch.appSecretName" . }}
  {{- if and (ne $appSecretName "langwatch-app-secrets") (eq ($langySecrets.existingSecretName | default "") "langwatch-app-secrets") }}
    {{- $errors = append $errors (printf "langyagent.secrets.existingSecretName is still the default %q but the app Secret is named %q. The app, the workers, and the agent pod would all mount a Secret this install does not have. Set langyagent.secrets.existingSecretName to %q, or to whichever Secret holds %s (the same mirroring the gateway subchart needs). To run without the Langy assistant instead, set langyagent.chartManaged=false." "langwatch-app-secrets" $appSecretName $appSecretName $langyKey) }}
  {{- end }}
  {{/* A configured key that collides with one of the app Secret's own keys would
       emit the same Secret.data entry twice, and the second write wins — Langy's
       random value would silently become the session secret or the gateway
       token. Refuse rather than quietly conflating two credentials whose blast
       radii are meant to be separate. Only when both live in the same Secret;
       an operator-owned Secret elsewhere may name its key whatever it likes. */}}
  {{- if eq $langySecretName (include "langwatch.appSecretName" .) }}
    {{- $reserved := list "credentialsEncryptionKey" "nextAuthSecret" "virtualKeyPepper" }}
    {{- if (.Values.gateway).chartManaged }}
      {{- $reserved = concat $reserved (list (include "langwatch.gatewayInternalSecretKey" .) (include "langwatch.gatewayJwtSecretKey" .)) }}
    {{- end }}
    {{- $reserved = append $reserved (include "langwatch.nlpInternalSecretKey" .) }}
    {{- if has $langyKey $reserved }}
      {{- $errors = append $errors (printf "langyagent.secrets.internalSecretKey is %q, which is already a key of the app Secret %q. Langy would overwrite that credential with its own value. Pick a distinct key name (the default is LANGY_INTERNAL_SECRET), or point langyagent.secrets.existingSecretName at a separate Secret." $langyKey $langySecretName) }}
    {{- end }}
  {{- end }}
  {{- $chartWritesIt := and .Values.autogen.enabled (empty .Values.secrets.existingSecret) (eq $langySecretName (include "langwatch.appSecretName" .)) }}
  {{- if not $chartWritesIt }}
    {{- $found := lookup "v1" "Secret" .Release.Namespace $langySecretName }}
    {{- $hint := printf "Either add the key to that Secret (kubectl -n %s create secret generic %s --from-literal=%s=$(openssl rand -hex 32), or patch it if it already exists), point langyagent.secrets.existingSecretName at the Secret that does hold it, or let the chart generate it by leaving autogen.enabled=true with no secrets.existingSecret override." .Release.Namespace $langySecretName $langyKey }}
    {{/* Only the "Secret is readable but the key is missing" case is reported,
         and reporting it needs no permission beyond the read on the line above.

         A Secret that is absent is deliberately NOT reported. `lookup` returns
         the same empty result for "not there" and "no cluster behind this
         render", so telling them apart takes a SECOND read whose only job is to
         prove the cluster is visible — and every candidate for that read costs
         a permission the chart otherwise does not need. kube-system was
         cluster-scoped, which is the bug this whole change exists to remove.
         The namespace's own default ServiceAccount is at least namespaced, but
         `get serviceaccounts` is still a distinct grant a role can withhold,
         so it reintroduces the same class of failure in a smaller blast radius.
         Neither is worth a hard render failure for an operator whose setup is
         correct, in service of a message.

         What that costs: a completely absent Secret is no longer named at
         render time. It surfaces as CreateContainerConfigError on the pods,
         which is exactly where it surfaced before this guard existed. What it
         keeps is the case operators actually hit — the Secret is there and the
         one key was never added — reported precisely, for free. */}}
    {{- if and $found (not (index ($found.data | default dict) $langyKey)) }}
      {{- $errors = append $errors (printf "Langy is enabled (langyagent.chartManaged=true) but Secret %q in namespace %q has no %q key. The app, the workers, and the agent pod all read that one key to authenticate to each other. %s" $langySecretName .Release.Namespace $langyKey $hint) }}
    {{- end }}
  {{- end }}
{{- end }}

{{/* Output errors and warnings */}}
{{- if $errors }}
{{- fail (printf "Secret validation failed:\n%s" (join "\n" $errors)) }}
{{- end }}

{{- if $warnings }}
{{- range $warning := $warnings }}
{{- printf "WARNING: %s\n" $warning }}
{{- end }}
{{- end }}

{{- end }}

{{/* ============================================================ */}}
{{/* Email provider guard                                          */}}
{{/* ============================================================ */}}

{{/* Fail the render when app.email.provider names a gateway that nothing
     configures. The app treats EMAIL_PROVIDER as authoritative and never falls
     back to another gateway, so without this the mistake surfaces at the first
     alert instead of at install time.

     Skipped when extraEnvs or extraEnvFrom are in play: those can carry the
     provider's settings (an SMTP_URL from a pre-existing Secret, AWS_REGION
     alongside IRSA credentials) and the chart cannot see inside them. They
     reach one Deployment each, though, while the gateway is shared by both, so
     every Deployment that sends email has to have a source of its own for the
     bypass to hold. */}}
{{- define "langwatch.emailProviderGuard" -}}
{{- if hasKey .Values.app.email "enabled" }}
{{- fail "app.email.enabled no longer exists: naming app.email.provider is what turns email on. Set app.email.provider to sendgrid, ses, smtp or resend and remove app.email.enabled." }}
{{- end }}
{{- $provider := .Values.app.email.provider }}
{{- if $provider }}
{{- $providers := .Values.app.email.providers }}
{{- $configured := dict
      "sendgrid" (or $providers.sendgrid.apiKey.value $providers.sendgrid.apiKey.secretKeyRef.name)
      "resend"   (or $providers.resend.apiKey.value $providers.resend.apiKey.secretKeyRef.name)
      "smtp"     (or $providers.smtp.url.value $providers.smtp.url.secretKeyRef.name $providers.smtp.host)
      "ses"      $providers.ses.region }}
{{- if not (hasKey $configured $provider) }}
{{- fail (printf "app.email.provider is %q, which is not one of: sendgrid, ses, smtp, resend." $provider) }}
{{- end }}
{{- if not (get $configured $provider) }}
{{- $needed := list }}
{{- if not (or .Values.app.extraEnvs .Values.app.extraEnvFrom) }}
{{- $needed = append $needed "app.extraEnvs / app.extraEnvFrom" }}
{{- end }}
{{- if and .Values.workers.enabled (not (or .Values.workers.extraEnvs .Values.workers.extraEnvFrom)) }}
{{- $needed = append $needed "workers.extraEnvs / workers.extraEnvFrom" }}
{{- end }}
{{- if $needed }}
{{- fail (printf "app.email.provider is %q, but app.email.providers.%s is empty. Configure it, pick another provider, or supply its settings through %s. The web application sends invitations and password resets, the workers send scheduled reports and alert notifications, and each Deployment reads only its own extra environment." $provider $provider (join " and " $needed)) }}
{{- end }}
{{- end }}
{{- end }}
{{- end -}}

{{/* ============================================================ */}}
{{/* nlpgo timeout coordination                                    */}}
{{/* ============================================================ */}}

{{/* The engine's code-block ceiling, range-checked, as a bare number.

     The check lives WITH the value rather than in the NLP Deployment because
     `langwatch.sharedEnv` hands the same number to the app and the workers,
     and those render even when `langwatch_nlp.enabled` is false (an external,
     shared or serverless nlpgo). A guard placed inside the optional Deployment
     does not run in that supported mode, so an out-of-range ceiling would
     reach the app and workers unchecked and their derived client deadline
     would cut every turn short of the engine's own ceiling.

     710 is the ceiling — the engine's stream idle timeout default, 720
     (`NLPGO_ENGINE_STREAM_IDLE_TIMEOUT_SECONDS`, `httpapi.DefaultStreamIdleTimeout`
     in services/nlpgo), minus the 10s margin
     (`CODE_BLOCK_TIMEOUT_SAFETY_MARGIN_SECONDS`) that the studio's Lambda
     clamp subtracts before it silently clamps a Lambda's env override.
     Anything above 710
     races the stream shutting down with no margin left for nlpgo to report
     its own timeout first — and, left at 720, would sail through here and
     be silently cut to 710 on the Lambda path, the exact two-numbers drift
     this pair exists to prevent.

     With `langwatch_nlp.enabled` false the engine is external and the chart
     cannot impose the ceiling, only report it to the clients. The value is
     passed through as given: the operator sets the real ceiling on the external
     service and matches it here, and the chart has no way to check that pairing,
     so it does not pretend to. */}}
{{- define "langwatch.codeBlockTimeoutSeconds" -}}
{{- $raw := .Values.langwatch_nlp.codeBlockTimeoutSeconds | default 600 -}}
{{- $seconds := int $raw -}}
{{- $streamIdleTimeoutSeconds := 720 -}}
{{- $safetyMarginSeconds := 10 -}}
{{- $maxSeconds := sub $streamIdleTimeoutSeconds $safetyMarginSeconds -}}
{{/* An explicit 0 never reaches this check: `default` above counts it as empty and
     substitutes 600, so 0 is indistinguishable from unset by the time we get here.
     Everything else unusable does reach it — `int` reads a value it cannot parse as
     a whole number as 0, and passes a negative one straight through. */}}
{{- if lt $seconds 1 -}}
{{- fail (printf "langwatch_nlp.codeBlockTimeoutSeconds must be a positive whole number of seconds, at most %d. Got %v. Helm reads a value it cannot parse as a whole number — text, a fraction, exponent notation, or a number past int64 — as 0, and passes a negative one through unchanged, so without this check either would reach every nlpgo caller as its ceiling." $maxSeconds $raw) -}}
{{- end -}}
{{- if gt $seconds $maxSeconds -}}
{{- fail (printf "langwatch_nlp.codeBlockTimeoutSeconds must stay at or below %d — the engine's %ds stream idle timeout (NLPGO_ENGINE_STREAM_IDLE_TIMEOUT_DEFAULT_SECONDS) minus the %ds safety margin (CODE_BLOCK_TIMEOUT_SAFETY_MARGIN_SECONDS) that lets nlpgo report its own timeout before the enclosing Lambda deadline fires. Got %d." $maxSeconds $streamIdleTimeoutSeconds $safetyMarginSeconds $seconds) -}}
{{- end -}}
{{- $seconds -}}
{{- end -}}

{{/* Refuses an extraEnvs list that sets a timeout variable the chart owns.
     Two of them are reserved: setting either by hand puts a second, unchecked
     number next to `langwatch_nlp.codeBlockTimeoutSeconds` in exactly the
     processes that must agree on one.

     Call with (dict "envs" <list> "path" "<values path>"); `path` only names
     the offending list in the message. */}}
{{- define "langwatch.assertNoReservedTimeoutEnvs" -}}
{{- range .envs }}
{{- if or (eq .name "NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS") (eq .name "NLPGO_ENGINE_STREAM_IDLE_TIMEOUT_SECONDS") }}
{{- fail (printf "%s must not set %s — it is a reserved timeout env var; use langwatch_nlp.codeBlockTimeoutSeconds instead" $.path .name) }}
{{- end }}
{{- end }}
{{- end -}}

{{/* ============================================================ */}}
{{/* Shared Environment Variables                                  */}}
{{/* ============================================================ */}}
{{/* Common env vars shared between app and workers deployments */}}

{{/* Private model endpoints (ADR-203): the app and the workers sign an organization's bindings with
     the private key and hand the public key to each per-project NLP Lambda they create. Only those
     two containers get them: a migrate job, a hook or the NLP service holding the signing key could
     forge bindings. Optional keys of the app Secret, never generated: without them no bindings are
     sent or honoured. Keys and rotation: .env.example and ADR-203. */}}
{{- define "langwatch.privateEndpointsEnv" }}
- name: LANGWATCH_PRIVATE_ENDPOINTS_SIGNING_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "langwatch.appSecretName" . }}
      key: LANGWATCH_PRIVATE_ENDPOINTS_SIGNING_KEY
      optional: true
- name: LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "langwatch.appSecretName" . }}
      key: LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY
      optional: true
{{- end }}

{{- define "langwatch.sharedEnv" }}
- name: NODE_ENV
  value: {{ .Values.app.nodeEnv | default .Values.global.env | default "production" }}

- name: BASE_HOST
  value: {{ .Values.app.http.baseHost | default "http://localhost:5560" }}

{{/* The address this installation answers on, and the one BetterAuth measures
     every callback, redirect and same-origin check against. Shared rather than
     app-only: the auth module is imported wherever the app code is, so a
     workers or cronjob process without it boots into
     "[better-auth] Base URL could not be determined" and builds its links off
     nothing. Same value everywhere, so no process can disagree with another
     about what this installation is called. */}}
- name: NEXTAUTH_URL
  value: {{ .Values.app.http.publicUrl | default .Values.app.http.baseHost | default "http://localhost:5560" }}

{{/* SKIP_ENV_VALIDATION is no longer emitted: no process reads it, since config
     parses at each owner (ADR-132). app.features.skipEnvValidation is inert. */}}
{{- if .Values.app.features.disableStrictPiiRedaction }}
- name: OPS_PII_STRICT_REDACTION_DISABLED
  value: "1"
{{- end }}

{{/* Read by the app and workers to save and prepare Bedrock rows; the NLP
     service and the gateway read the same variable, so all of them agree. */}}
- name: BEDROCK_UNSAFE_ALLOW_AMBIENT_CREDENTIALS
  value: {{ ternary "true" "false" (eq (toString .Values.global.bedrockAmbientCredentials) "true") | quote }}

{{- if include "langwatch.nlpServiceConfigured" . }}
- name: LANGWATCH_NLP_SERVICE
  value: {{ include "langwatch.nlpServiceUrl" . }}
{{- end }}

{{/* Shared credential for the app -> NLP service hop. The app sends it on every
     NLP request and the NLP service refuses requests that do not carry it, so
     both ends read the same key of the same Secret and can never disagree.

     `optional: true` is deliberate, and is what makes an upgrade safe: an
     install that brings its own Secret (autogen off, or a Secret written by
     external-secrets / terraform) has no such key yet. Absent, the variable is
     simply unset on both ends, the NLP service keeps accepting unauthenticated
     requests, and the install carries on working, instead of three pods dying
     in CreateContainerConfigError over a key nothing told the operator to add.
     Adding the key to that Secret and rolling the Deployments turns it on. */}}
- name: LANGWATCH_NLP_INTERNAL_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ include "langwatch.appSecretName" . }}
      key: {{ include "langwatch.nlpInternalSecretKey" . }}
      optional: true
- name: LANGEVALS_ENDPOINT
  value: {{ .Values.app.upstreams.langevals.scheme | default "http" }}://{{ .Values.app.upstreams.langevals.name | default (printf "%s-langevals" .Release.Name) }}:{{ .Values.app.upstreams.langevals.port | default 5562 }}

# Engine code-block timeout (seconds), propagated to all processes that invoke
# nlpgo. Range-checked by the helper, which is why this is emitted through it
# and not read straight from values.
- name: NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS
  value: {{ include "langwatch.codeBlockTimeoutSeconds" . | quote }}

# PostgreSQL connection string
{{- if .Values.postgresql.chartManaged }}
- name: PGUSER
  value: {{ default "postgres" .Values.postgresql.auth.username | quote }}
- name: PGPASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ if .Values.postgresql.auth.existingSecret }}{{ .Values.postgresql.auth.existingSecret }}{{ else }}{{ .Release.Name }}-postgresql{{ end }}
      key: {{ if .Values.postgresql.auth.existingSecret }}{{ if eq (default "postgres" .Values.postgresql.auth.username) "postgres" }}{{ .Values.postgresql.auth.secretKeys.adminPasswordKey | default "postgres-password" }}{{ else }}{{ .Values.postgresql.auth.secretKeys.passwordKey | default "password" }}{{ end }}{{ else }}{{ if eq (default "postgres" .Values.postgresql.auth.username) "postgres" }}postgres-password{{ else }}password{{ end }}{{ end }}
- name: PGHOST
  value: "{{ .Release.Name }}-postgresql"
- name: PGDATABASE
  value: {{ .Values.postgresql.auth.database | quote }}
- name: DATABASE_URL
  value: "postgresql://$(PGUSER):$(PGPASSWORD)@$(PGHOST):5432/$(PGDATABASE)"
{{- else }}
- name: DATABASE_URL
  {{- if .Values.postgresql.external.connectionString.value }}
  value: {{ .Values.postgresql.external.connectionString.value | quote }}
  {{- else }}
  valueFrom:
    secretKeyRef:
      name: {{ .Values.postgresql.external.connectionString.secretKeyRef.name }}
      key: {{ .Values.postgresql.external.connectionString.secretKeyRef.key }}
  {{- end }}
{{- end }}

# Redis connection string
{{- if .Values.redis.chartManaged }}
{{- if .Values.redis.auth.enabled }}
- name: REDIS_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ if .Values.redis.auth.existingSecret }}{{ .Values.redis.auth.existingSecret }}{{ else }}{{ .Release.Name }}-redis{{ end }}
      key: {{ if .Values.redis.auth.existingSecret }}{{ .Values.redis.auth.secretKeys.passwordKey | default "password" }}{{ else }}redis-password{{ end }}
- name: REDIS_HOST
  value: "{{ .Release.Name }}-redis-master"
- name: REDIS_URL
  value: "redis://:$(REDIS_PASSWORD)@$(REDIS_HOST):6379"
{{- else }}
- name: REDIS_URL
  value: "redis://{{ .Release.Name }}-redis-master:6379"
{{- end }}
{{- else }}
{{- if eq .Values.redis.external.architecture "standalone" }}
- name: REDIS_URL
{{- else}}
- name: REDIS_CLUSTER_ENDPOINTS
{{- end }}
{{- if .Values.redis.external.connectionString.value }}
  value: {{ .Values.redis.external.connectionString.value | quote }}
{{- else }}
  valueFrom:
    secretKeyRef:
      name: {{ .Values.redis.external.connectionString.secretKeyRef.name }}
      key: {{ .Values.redis.external.connectionString.secretKeyRef.key }}
{{- end }}
{{- end }}

# ClickHouse connection
{{- if .Values.clickhouse.chartManaged }}
{{- $chSecretName := include "langwatch.clickhouse.secretName" . }}
{{- $chDefaultName := include "langwatch.clickhouse.serviceName" . }}
{{- if eq $chSecretName $chDefaultName }}
{{/* Langwatch-owned secret — URL is stored as a secret key */}}
- name: CLICKHOUSE_URL
  valueFrom:
    secretKeyRef:
      name: {{ $chSecretName }}
      key: url
{{- else }}
{{/* User-provided existingSecret — construct URL from password at runtime */}}
- name: CLICKHOUSE_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ $chSecretName }}
      key: {{ include "langwatch.clickhouse.secretKey" . }}
- name: CLICKHOUSE_URL
  value: "http://default:$(CLICKHOUSE_PASSWORD)@{{ include "langwatch.clickhouse.serviceName" . }}:8123/langwatch"
{{- end }}
{{- if gt (int (.Values.clickhouse).replicas) 1 }}
- name: CLICKHOUSE_CLUSTER
  value: "langwatch"
{{- end }}
{{- else }}
- name: CLICKHOUSE_URL
  {{- if .Values.clickhouse.external.url.value }}
  value: {{ .Values.clickhouse.external.url.value | quote }}
  {{- else }}
  valueFrom:
    secretKeyRef:
      name: {{ .Values.clickhouse.external.url.secretKeyRef.name }}
      key: {{ .Values.clickhouse.external.url.secretKeyRef.key }}
  {{- end }}
{{- if .Values.clickhouse.external.cluster }}
- name: CLICKHOUSE_CLUSTER
  value: {{ .Values.clickhouse.external.cluster | quote }}
{{- end }}
{{- end }}
{{- /* The app reader (ADR-272 slice 4): its URLs come from the hook Secret, or the operator's. */}}
{{- if and .Values.clickhouse.chartManaged .Values.clickhouse.appReader.enabled }}
{{- $readerSecret := include "langwatch.clickhouse.appReaderSecret" . }}
- name: CLICKHOUSE_READER_URL
  valueFrom:
    secretKeyRef:
      name: {{ $readerSecret }}
      key: CLICKHOUSE_READER_URL
{{- if gt (float64 .Values.clickhouse.appReader.shadowSampleRate) 0.0 }}
- name: CLICKHOUSE_ENFORCING_READER_URL
  valueFrom:
    secretKeyRef:
      name: {{ $readerSecret }}
      key: CLICKHOUSE_ENFORCING_READER_URL
- name: CLICKHOUSE_SHADOW_SAMPLE_RATE
  value: {{ .Values.clickhouse.appReader.shadowSampleRate | quote }}
{{- end }}
{{- end }}
{{- /* The app writer (ADR-272 Decided 12): its URL comes from the hook Secret, or the operator's. */}}
{{- if and .Values.clickhouse.chartManaged .Values.clickhouse.appWriter.enabled }}
- name: CLICKHOUSE_WRITER_URL
  valueFrom:
    secretKeyRef:
      name: {{ include "langwatch.clickhouse.appWriterSecret" . }}
      key: CLICKHOUSE_WRITER_URL
{{- end }}
{{- if .Values.clickhouse.appReader.enforce }}
- name: CLICKHOUSE_TENANCY_ENFORCE
  value: "true"
{{- end }}
{{- $workerReplicas := 0 }}
{{- if .Values.workers.enabled }}
  {{- $workerReplicas = int .Values.workers.replicaCount }}
{{- else }}
  {{- $workerReplicas = int .Values.app.replicaCount }}
{{- end }}
{{- $clientReplicas := add (int .Values.app.replicaCount) $workerReplicas }}
{{- $serverNodes := int .Values.clickhouse.external.serverNodes }}
{{- $serverMaxConcurrentQueries := int .Values.clickhouse.external.serverMaxConcurrentQueries }}
{{- if .Values.clickhouse.chartManaged }}
  {{- $serverNodes = int .Values.clickhouse.replicas }}
  {{- /* The image's own default: 25 queries per core (cores rounded up), at most 200. */}}
  {{- $cpu := toString .Values.clickhouse.cpu }}
  {{- $cpuMillis := 0 }}
  {{- if hasSuffix "m" $cpu }}
    {{- $cpuMillis = int (trimSuffix "m" $cpu) }}
  {{- else }}
    {{- $cpuMillis = int (mulf (float64 $cpu) 1000) }}
  {{- end }}
  {{- $cores := max 1 (div (add $cpuMillis 999) 1000) }}
  {{- $imageMaxConcurrentQueries := min (mul $cores 25) 200 }}
  {{- $serverMaxConcurrentQueries = int (index (.Values.clickhouse.env | default dict) "MAX_CONCURRENT_QUERIES" | default $imageMaxConcurrentQueries) }}
{{- end }}
- name: CLICKHOUSE_CLIENT_REPLICAS
  value: {{ $clientReplicas | quote }}
- name: CLICKHOUSE_SERVER_NODES
  value: {{ $serverNodes | quote }}
- name: CLICKHOUSE_SERVER_MAX_CONCURRENT_QUERIES
  value: {{ $serverMaxConcurrentQueries | quote }}
{{- if .Values.clickhouse.client.maxOpenConnections }}
- name: CLICKHOUSE_MAX_OPEN_CONNECTIONS
  value: {{ .Values.clickhouse.client.maxOpenConnections | int64 | quote }}
{{- end }}
{{- $chCold := (.Values.clickhouse).cold }}
{{- if $chCold.enabled }}
- name: CLICKHOUSE_COLD_STORAGE_ENABLED
  value: "true"
- name: CLICKHOUSE_COLD_STORAGE_DEFAULT_TTL_DAYS
  value: {{ $chCold.defaultTtlDays | default "49" | int64 | quote }}
{{- end }}
{{/* Backup-status gauges (system.backup_log) are opt-OUT in the app/worker: an
     unset CLICKHOUSE_BACKUP_METRICS_ENABLED collects, so no deployment can lose
     the "Backup Reporting Absent" signal just by not knowing about the flag.
     The chart states it explicitly in both directions, coupled to the backup
     config: "true" wherever chart-managed backups run (or an operator forces it
     for out-of-band backups), "false" where this chart knows there are no
     backups and system.backup_log would not exist. */}}
{{- $chBackup := (.Values.clickhouse).backup }}
- name: CLICKHOUSE_BACKUP_METRICS_ENABLED
  value: {{ if or ($chBackup).enabled ($chBackup).metricsEnabled }}"true"{{ else }}"false"{{ end }}

{{/* LangWatchQL query credentials (issue #8258: the app always owns the LWQL
     access model). The app self-provisions the whole access model at boot —
     ClickHouse user/profile/policy/grants/named collection, and the
     PostgreSQL lwql_ro reader — on every path, chart-managed ClickHouse
     included. The chart's only job is handing over the two passwords the app
     converges those identities with.

     Where the passwords live: an operator-supplied `secrets.existingSecret`
     carries them; otherwise, when the chart generates them (autogen), they are
     in the chart-owned `langwatch.lwql.passwordSecretName` Secret — a
     pre-install,pre-upgrade,pre-rollback hook, so the render Job finds them on a first upgrade
     before the app Secret is healed (see templates/lwql-passwords-secret.yaml);
     with autogen off and no existingSecret the operator hand-creates the app
     Secret, so they come from there. All three pre-exist before the render hook.

     `optional: true` is deliberate: a Secret without these keys means
     LangWatchQL simply stays unprovisioned (fail-closed refusals) instead of
     the pod dying in CreateContainerConfigError. */}}
{{- if .Values.lwql.enabled }}
{{- $lwqlPwSecret := include "langwatch.lwql.passwordSecret" . }}
- name: LWQL_CLICKHOUSE_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ $lwqlPwSecret }}
      key: {{ include "langwatch.lwql.clickhousePasswordKey" . }}
      optional: true
- name: LWQL_POSTGRES_READER_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ $lwqlPwSecret }}
      key: {{ include "langwatch.lwql.postgresReaderPasswordKey" . }}
      optional: true
{{- end }}

# Credentials encryption key
{{- if .Values.app.credentialsEncryptionKey.secretKeyRef.name }}
- name: CREDENTIALS_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ .Values.app.credentialsEncryptionKey.secretKeyRef.name }}
      key: {{ .Values.app.credentialsEncryptionKey.secretKeyRef.key }}
{{- else if .Values.secrets.existingSecret }}
- name: CREDENTIALS_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secrets.existingSecret }}
      key: {{ .Values.secrets.secretKeys.credentialsEncryptionKey | default "credentialsEncryptionKey" }}
{{- else if .Values.autogen.enabled }}
- name: CREDENTIALS_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ include "langwatch.appSecretName" . }}
      key: credentialsEncryptionKey
{{- end }}

{{/* Previous credentials key, set only during a rotation. Every process that
     gets CREDENTIALS_SECRET gets this too, so data written under the old key
     stays readable while it is re-encrypted. Never generated: an install that
     names no previous key renders no variable.

     Precedence: an explicit secretKeyRef, then an inline value, then the key
     secrets.secretKeys.credentialsEncryptionKeyPrevious names inside
     secrets.existingSecret. */}}
{{- $credsPrevious := (.Values.app.credentialsEncryptionKey).previous | default dict }}
{{- $credsPreviousKey := (.Values.secrets.secretKeys).credentialsEncryptionKeyPrevious | default "" }}
{{- if ($credsPrevious.secretKeyRef).name }}
- name: CREDENTIALS_SECRET_PREVIOUS
  valueFrom:
    secretKeyRef:
      name: {{ $credsPrevious.secretKeyRef.name }}
      key: {{ $credsPrevious.secretKeyRef.key }}
{{- else if $credsPrevious.value }}
- name: CREDENTIALS_SECRET_PREVIOUS
  value: {{ $credsPrevious.value | quote }}
{{- else if and .Values.secrets.existingSecret $credsPreviousKey }}
- name: CREDENTIALS_SECRET_PREVIOUS
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secrets.existingSecret }}
      key: {{ $credsPreviousKey }}
{{- end }}

# Evaluators - Google AI Integration
{{- if .Values.app.evaluators.google.enabled }}
{{- include "langwatch.secretOrValue" (dict "envName" "GOOGLE_APPLICATION_CREDENTIALS" "fieldValues" .Values.app.evaluators.google.credentials) }}
{{- end }}

# Telemetry - Usage analytics collection
- name: DISABLE_USAGE_STATS
  value: {{ (not (ternary .Values.app.telemetry.usage.enabled true (hasKey .Values.app.telemetry.usage "enabled"))) | quote }}
{{- /* Telemetry - Prometheus metrics collection. The processes open their own
       scrape listener only with a prometheus exporter and METRICS_API_KEY (ADR-175). */}}
{{- if .Values.app.telemetry.metrics.enabled }}
- name: OTEL_METRICS_EXPORTER
  value: "prometheus"
- name: OTEL_EXPORTER_PROMETHEUS_PORT
  value: {{ include "langwatch.metricsPort" . | quote }}
{{- include "langwatch.secretOrValue" (dict "envName" "METRICS_API_KEY" "fieldValues" .Values.app.telemetry.metrics.apiKey) }}
{{- end }}

# Dataplane Object Storage (shared between datasets and stored-objects;
# emitted under the legacy `dataplane` value key for
# backwards compatibility — the bucket/container carries BOTH dataset
# uploads and externalized scenario media in this release).
{{- if .Values.app.dataplane.enabled }}
{{- if eq .Values.app.dataplane.provider "azureBlob" }}
# Azure Blob backend (AC37, issue #4133). STORED_OBJECTS_BACKEND is the
# EXPLICIT toggle resolveProjectStorageDestination reads — AZURE_BLOB_* env
# presence alone never selects this backend, only this value does, which is
# why the connection settings below can outlive it (see legacyAzureRead).
- name: STORED_OBJECTS_BACKEND
  value: "azure"
{{- if or .Values.app.dataplane.objectRetentionConfirmed .Values.app.dataplane.providers.azureBlob.spoolRetentionConfirmed }}
# Azure refuses oversized writes (trace spool, staging, group-queue, evaluation
# inputs) until the operator states that the container has a lifecycle rule for
# every prefix in the values.yaml table. That policy is management-plane; the
# app holds a data-plane key and cannot read it back, so this is an assertion,
# not a check. The earlier spool-only value still sets it (expand; stops being
# read in 3.23). It gates only the WRITE path, so a legacyAzureRead migration
# reads existing objects without it.
- name: OBJECT_RETENTION_CONFIRMED
  value: "true"
{{- end }}
{{- else }}
- name: STORED_OBJECTS_BACKEND
  value: "s3"
# Emit S3_BUCKET_NAME — the app/server reads this name across all
# storage code paths (storage.ts, stored-objects.service.ts,
# env-create.mjs). The legacy `S3_BUCKET` env was a no-op for every
# vanilla helm install because nothing read it; emitting it was a
# silent bug that this fix resolves by aligning on S3_BUCKET_NAME.
- name: S3_BUCKET_NAME
  value: {{ .Values.app.dataplane.bucket | quote }}
{{- include "langwatch.secretOrValue" (dict "envName" "S3_ENDPOINT" "fieldValues" .Values.app.dataplane.providers.awsS3.endpoint) }}
{{- include "langwatch.secretOrValue" (dict "envName" "S3_REGION" "fieldValues" .Values.app.dataplane.providers.awsS3.region) }}
{{- include "langwatch.secretOrValue" (dict "envName" "S3_ACCESS_KEY_ID" "fieldValues" .Values.app.dataplane.providers.awsS3.accessKeyId) }}
{{- include "langwatch.secretOrValue" (dict "envName" "S3_SECRET_ACCESS_KEY" "fieldValues" .Values.app.dataplane.providers.awsS3.secretAccessKey) }}
{{- include "langwatch.secretOrValue" (dict "envName" "S3_KEY_SALT" "fieldValues" .Values.app.dataplane.providers.awsS3.keySalt) }}
{{- end }}
{{- /* Where clients send upload bytes (#9666): straight to the bucket, or through
       LangWatch's signed route when browsers and SDKs cannot reach the bucket. */}}
{{- with .Values.app.dataplane.uploads }}
{{- if not (has (toString .) (list "direct" "through-langwatch")) }}
{{- fail (printf "app.dataplane.uploads is %q; use direct or through-langwatch, or leave it empty for direct." (toString .)) }}
{{- end }}
- name: STORED_OBJECTS_UPLOADS
  value: {{ . | quote }}
{{- end }}
{{/* The active provider's WRITE configuration above never depends on the
     legacy read flags below — an Azure->S3 migration must configure S3
     writes exactly like a plain S3 install, or new writes silently fall
     back to local storage while the operator believes S3 is live.

     Azure connection settings are emitted when Azure is the active write
     backend OR when legacyAzureRead is set for an Azure->S3 migration. The
     app's driver registration resolves these for READS independently of the
     write toggle, so keeping them after the switch is what lets already
     written azure-blob:// objects stay readable — the mirror of
     legacyS3ReadBucket in the other direction. */}}
{{- if or (eq .Values.app.dataplane.provider "azureBlob") .Values.app.dataplane.legacyAzureRead }}
{{- include "langwatch.secretOrValue" (dict "envName" "AZURE_BLOB_ACCOUNT_NAME" "fieldValues" .Values.app.dataplane.providers.azureBlob.accountName) }}
- name: AZURE_BLOB_AUTH_MODE
  value: {{ .Values.app.dataplane.providers.azureBlob.authMode | default "sharedKey" | quote }}
{{- if eq (.Values.app.dataplane.providers.azureBlob.authMode | default "sharedKey") "sharedKey" }}
{{- include "langwatch.secretOrValue" (dict "envName" "AZURE_BLOB_ACCOUNT_KEY" "fieldValues" .Values.app.dataplane.providers.azureBlob.accountKey) }}
{{- end }}
{{- include "langwatch.secretOrValue" (dict "envName" "AZURE_BLOB_CONTAINER" "fieldValues" .Values.app.dataplane.providers.azureBlob.container) }}
{{- if or .Values.app.dataplane.providers.azureBlob.endpoint.value .Values.app.dataplane.providers.azureBlob.endpoint.secretKeyRef.name }}
{{- include "langwatch.secretOrValue" (dict "envName" "AZURE_BLOB_ENDPOINT" "fieldValues" .Values.app.dataplane.providers.azureBlob.endpoint) }}
{{- end }}
{{- if or .Values.app.dataplane.providers.azureBlob.authorityHost.value .Values.app.dataplane.providers.azureBlob.authorityHost.secretKeyRef.name }}
{{- include "langwatch.secretOrValue" (dict "envName" "AZURE_BLOB_AUTHORITY_HOST" "fieldValues" .Values.app.dataplane.providers.azureBlob.authorityHost) }}
{{- end }}
{{- if or .Values.app.dataplane.providers.azureBlob.tokenAudience.value .Values.app.dataplane.providers.azureBlob.tokenAudience.secretKeyRef.name }}
{{- include "langwatch.secretOrValue" (dict "envName" "AZURE_BLOB_TOKEN_AUDIENCE" "fieldValues" .Values.app.dataplane.providers.azureBlob.tokenAudience) }}
{{- end }}
{{- end }}
{{/* Gated on azureBlob being ACTIVE, not just on the bucket being set: when
     S3 is the active provider its write block above already emits
     S3_BUCKET_NAME, and a second entry with a different value would be a
     duplicate env var whose winner is undefined. */}}
{{- if and (eq .Values.app.dataplane.provider "azureBlob") .Values.app.dataplane.legacyS3ReadBucket }}
# Retains reads for persisted s3:// stored-object URIs and legacy consumers
# that already carry an S3 bucket/key after writes switch to Azure. This does
# not route provider-derived dataset chunks or GroupQueue durable payloads:
# migrate every dataset and drain GroupQueue before cutover. Omit on a
# greenfield Azure install.
- name: S3_BUCKET_NAME
  value: {{ .Values.app.dataplane.legacyS3ReadBucket | quote }}
{{- include "langwatch.secretOrValue" (dict "envName" "S3_ENDPOINT" "fieldValues" .Values.app.dataplane.providers.awsS3.endpoint) }}
{{- include "langwatch.secretOrValue" (dict "envName" "S3_REGION" "fieldValues" .Values.app.dataplane.providers.awsS3.region) }}
{{- include "langwatch.secretOrValue" (dict "envName" "S3_ACCESS_KEY_ID" "fieldValues" .Values.app.dataplane.providers.awsS3.accessKeyId) }}
{{- include "langwatch.secretOrValue" (dict "envName" "S3_SECRET_ACCESS_KEY" "fieldValues" .Values.app.dataplane.providers.awsS3.secretAccessKey) }}
{{- include "langwatch.secretOrValue" (dict "envName" "S3_KEY_SALT" "fieldValues" .Values.app.dataplane.providers.awsS3.keySalt) }}
{{- end }}
{{- else if .Values.app.storedObjects.localFilesystem.enabled }}
# Single-replica local-filesystem fallback for stored-objects. ONLY safe
# when replicaCount == 1 because pods don't share a filesystem; a
# multi-pod deployment will end up with each pod able to read only the
# subset of files it personally wrote. The chart enforces the single
# replica constraint via a validation rule and the PVC is RWO by
# default. NOT for production. Operators who need multi-replica MUST
# enable dataplane with a real object-storage backend.
- name: LANGWATCH_LOCAL_STORAGE_PATH
  value: {{ .Values.app.storedObjects.localFilesystem.path | quote }}
{{- else }}
# Neither a bucket nor the local-filesystem volume: stored objects would land
# on the pods' ephemeral disk. Trace media then stays inline in ClickHouse
# instead of being moved there and lost on the next restart.
- name: RELEASE_TRACE_MEDIA_EXTRACTION
  value: "0"
{{- end }}

# NextAuth secret. Lives in sharedEnv (not just the app Deployment) because
# BetterAuth initializes eagerly at import time across every consumer of the
# app image — workers and the dataset-s3-migration hook Job both pull in the
# same module graph, so any of them can crash with "You are using the default
# secret" if this is missing, regardless of whether that consumer's own logic
# ever touches auth. Same secretKeyRef precedence everywhere (explicit
# override -> existingSecret -> autogen).
{{- if .Values.app.nextAuth.secret.secretKeyRef.name }}
- name: NEXTAUTH_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ .Values.app.nextAuth.secret.secretKeyRef.name }}
      key: {{ .Values.app.nextAuth.secret.secretKeyRef.key }}
{{- else if .Values.secrets.existingSecret }}
- name: NEXTAUTH_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secrets.existingSecret }}
      key: {{ .Values.secrets.secretKeys.nextAuthSecret | default "nextAuthSecret" }}
{{- else if .Values.autogen.enabled }}
- name: NEXTAUTH_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ include "langwatch.appSecretName" . }}
      key: nextAuthSecret
{{- end }}

# Enterprise license. Optional: without one the deployment runs the open
# source edition, which caps nothing it stores on your own infrastructure.
# Setting it here entitles the whole instance, so an operator does not have
# to activate a license per organization through the UI.
#
# In sharedEnv rather than the app Deployment because plan resolution runs in
# the workers too, and a worker that reads a different entitlement than the
# app would enforce different limits on the same organization.
{{- include "langwatch.secretOrValue" (dict "envName" "LANGWATCH_LICENSE_KEY" "fieldValues" .Values.app.license.key) }}

{{- /* The version this install reports in its license sync and its usage
       report, so we know which release each install runs. The app image tag is
       the release. Emitted on every render: it names the build and carries no
       decision. */}}
- name: SERVICE_VERSION
  value: {{ .Values.images.app.tag | default .Chart.AppVersion | quote }}

{{- /* How the install was deployed and which chart release rendered it. The
       usage report and the checkup preview carry both, and the chart release
       moves separately from the app image. */}}
- name: INSTALL_METHOD
  value: "helm"
- name: LANGWATCH_CHART_VERSION
  value: {{ .Chart.Version | quote }}

{{- /* LangWatch-hosted services. There is no switch that turns them on: the
       license decides what an install may call, and a license naming no hosted
       service reaches nothing. So a default render carries no LANGWATCH_CONNECT_
       variable, and an install that upgrades and changes no value behaves as it
       did. What is emitted here is the operator's overrides: the off switch an
       auditor asks for, and the addresses of a private LangWatch. In sharedEnv
       beside the license because the workers judge too, and an app and a worker
       disagreeing about which services are reachable would make the same query
       behave differently depending on which one ran it. */}}
{{- if .Values.app.connect.disabled }}
- name: LANGWATCH_CONNECT_DISABLED
  value: "true"
{{- end }}
{{- if .Values.app.connect.gatewayEndpoint }}
- name: LANGWATCH_CONNECT_GATEWAY_ENDPOINT
  value: {{ .Values.app.connect.gatewayEndpoint | quote }}
{{- end }}
{{- if .Values.app.connect.licenseEndpoint }}
- name: LANGWATCH_CONNECT_LICENSE_ENDPOINT
  value: {{ .Values.app.connect.licenseEndpoint | quote }}
{{- end }}
{{- if .Values.app.connect.instanceId }}
- name: LANGWATCH_CONNECT_INSTANCE_ID
  value: {{ .Values.app.connect.instanceId | quote }}
{{- end }}

# Email gateway. Naming a provider is what turns email on. In sharedEnv rather
# than the app Deployment because scheduled reports and alert notifications are
# dispatched by the workers, so a workers pod without a gateway configured
# fails every send it is responsible for.
{{- include "langwatch.emailProviderGuard" . }}
{{- if .Values.app.email.provider }}
- name: EMAIL_DEFAULT_FROM
  value: {{ .Values.app.email.defaultFrom | quote }}
- name: EMAIL_PROVIDER
  value: {{ .Values.app.email.provider | quote }}
{{- if eq .Values.app.email.provider "sendgrid" }}
{{- include "langwatch.secretOrValue" (dict "envName" "SENDGRID_API_KEY" "fieldValues" .Values.app.email.providers.sendgrid.apiKey) }}
{{- end }}
{{- if eq .Values.app.email.provider "ses" }}
# USE_AWS_SES is what the mailer checks; credentials come from the pod's IAM
# role (IRSA) unless AWS_* are supplied via app.extraEnvs.
- name: USE_AWS_SES
  value: "true"
{{- /* Emitted only when set: an empty entry would shadow an AWS_REGION
       supplied through app.extraEnvs / app.extraEnvFrom. */}}
{{- if .Values.app.email.providers.ses.region }}
- name: AWS_REGION
  value: {{ .Values.app.email.providers.ses.region | quote }}
{{- end }}
{{- if .Values.app.email.providers.ses.endpoint }}
- name: AWS_SES_ENDPOINT
  value: {{ .Values.app.email.providers.ses.endpoint | quote }}
{{- end }}
{{- end }}
{{- if eq .Values.app.email.provider "smtp" }}
{{- if or .Values.app.email.providers.smtp.url.value .Values.app.email.providers.smtp.url.secretKeyRef.name }}
{{- include "langwatch.secretOrValue" (dict "envName" "SMTP_URL" "fieldValues" .Values.app.email.providers.smtp.url) }}
{{- else if .Values.app.email.providers.smtp.host }}
- name: SMTP_HOST
  value: {{ .Values.app.email.providers.smtp.host | quote }}
{{- if .Values.app.email.providers.smtp.port }}
- name: SMTP_PORT
  value: {{ .Values.app.email.providers.smtp.port | int64 | quote }}
{{- end }}
{{- /* Emptiness, not truthiness: `secure: false` is a real setting
       (force STARTTLS on 465) and must not be dropped. */}}
{{- if ne (toString .Values.app.email.providers.smtp.secure) "" }}
- name: SMTP_SECURE
  value: {{ .Values.app.email.providers.smtp.secure | toString | quote }}
{{- end }}
{{- if .Values.app.email.providers.smtp.user }}
- name: SMTP_USER
  value: {{ .Values.app.email.providers.smtp.user | quote }}
{{- include "langwatch.secretOrValue" (dict "envName" "SMTP_PASSWORD" "fieldValues" .Values.app.email.providers.smtp.password) }}
{{- end }}
{{- end }}
{{- end }}
{{- if eq .Values.app.email.provider "resend" }}
{{- include "langwatch.secretOrValue" (dict "envName" "RESEND_API_KEY" "fieldValues" .Values.app.email.providers.resend.apiKey) }}
{{- end }}
{{- end }}
{{- end }}

{{/* ============================================================ */}}
{{/* Wait-for-ClickHouse init container                            */}}
{{/* ============================================================ */}}


{{/* ============================================================ */}}
{{/* Metrics API Key Helper                                        */}}
{{/* ============================================================ */}}

{{/* Resolve the metrics/telemetry API key from value.
     NOTE: Only .value is supported here because Prometheus bearer_token is a static
     config field in a ConfigMap, not a pod env var. secretKeyRef for the metrics API
     key is handled separately via sharedEnv for the app/worker containers. */}}
{{/* The port the Node processes serve the Prometheus scrape on. */}}
{{- define "langwatch.metricsPort" -}}9464{{- end -}}

{{- define "langwatch.metricsApiKey" -}}
  {{- if .Values.app.telemetry.metrics.apiKey.value -}}
    {{- .Values.app.telemetry.metrics.apiKey.value -}}
  {{- end -}}
{{- end -}}

{{/* ============================================================ */}}
{{/* ClickHouse Helpers                                            */}}
{{/* ============================================================ */}}

{{/* ClickHouse: Secret name — langwatch chart owns the secret (passed to subchart via auth.existingSecret) */}}
{{/* The chart-managed ClickHouse Service name — its in-cluster DNS name and the
     stem of the credentials-Secret name. Must equal clickhouse-serverless.fullname
     EXACTLY: the subchart truncates the release name to 36 chars (leaving room for
     a -keeper-headless suffix), so any parent reference that did NOT truncate would
     name a Service that does not exist on a release name past 36 chars — every
     in-cluster URL would dial a closed host and the default-Secret-name comparison
     would flip. Single source for both, so the parent and subchart cannot disagree. */}}
{{- define "langwatch.clickhouse.serviceName" -}}
  {{- printf "%s-clickhouse" (.Release.Name | trunc 36 | trimSuffix "-") -}}
{{- end -}}

{{- define "langwatch.clickhouse.secretName" -}}
  {{- if .Values.clickhouse.auth.existingSecret -}}
    {{- tpl .Values.clickhouse.auth.existingSecret . -}}
  {{- else -}}
    {{- include "langwatch.clickhouse.serviceName" . -}}
  {{- end -}}
{{- end -}}

{{/*
  Umbrella fullname. Every resource this chart renders is named after the
  release (`<release>-app`, `<release>-postgresql`, …), so fullname IS the
  release name. Kept as a named helper so cross-references read intentionally
  and a future naming change has one edit site.
*/}}
{{- define "langwatch.fullname" -}}
  {{- .Release.Name -}}
{{- end -}}

{{/*
  Name of the Secret the LangWatchQL access-render Job writes and every
  chart-managed ClickHouse pod mounts (issue #8258). Holds the two rendered
  files `lwql-access.yaml` (users.d) and `lwql-named-collection.yaml` (config.d).
  The subchart mount reads this through `clickhouse.lwqlAccess.secretName`, which
  values.yaml sets to `{{ include "langwatch.lwql.accessSecretName" $ }}`; the
  ClickHouse subchart's `templates/statefulset.yaml` resolves it with
  `tpl .Values.lwqlAccess.secretName $`, so `$` is the parent context and the
  helper resolves there — one source of truth, no literal to keep in sync.
*/}}
{{/* Key names in the app Secret for the AI Gateway shared-auth values. The
     gateway pod reads gateway.secrets.internalSecretKey / jwtSecretKey from the
     same Secret, so the app reads (and autogen writes) the same names. */}}
{{- define "langwatch.gatewayInternalSecretKey" -}}
{{- ((.Values.gateway).secrets).internalSecretKey | default "LW_GATEWAY_INTERNAL_SECRET" -}}
{{- end -}}

{{- define "langwatch.gatewayJwtSecretKey" -}}
{{- ((.Values.gateway).secrets).jwtSecretKey | default "LW_GATEWAY_JWT_SECRET" -}}
{{- end -}}

{{/* Key of the app Secret holding the app <-> NLP service shared credential.
     The env var name is fixed (both sides read LANGWATCH_NLP_INTERNAL_SECRET);
     only the key inside the Secret is configurable, for operators whose Secret
     is written by external-secrets or terraform under another name. */}}
{{- define "langwatch.nlpInternalSecretKey" -}}
{{- ((.Values.langwatch_nlp).secrets).internalSecretKey | default "LANGWATCH_NLP_INTERNAL_SECRET" -}}
{{- end -}}

{{/* Whether the LangWatchQL passwords come from the chart-owned passwords
     Secret (autogen with no secrets.existingSecret). That Secret always uses
     the default key names; an operator-owned Secret uses
     secrets.secretKeys.lwqlClickhousePassword / lwqlPostgresReaderPassword. */}}
{{- define "langwatch.lwql.passwordsChartOwned" -}}
{{- if and .Values.autogen.enabled (not .Values.secrets.existingSecret) }}true{{ end -}}
{{- end -}}

{{/* The Secret the LangWatchQL passwords are read from. */}}
{{- define "langwatch.lwql.passwordSecret" -}}
{{- .Values.secrets.existingSecret | default (ternary (include "langwatch.lwql.passwordSecretName" .) (include "langwatch.appSecretName" .) .Values.autogen.enabled) -}}
{{- end -}}

{{- define "langwatch.lwql.clickhousePasswordKey" -}}
{{- if include "langwatch.lwql.passwordsChartOwned" . -}}
LWQL_CLICKHOUSE_PASSWORD
{{- else -}}
{{- .Values.secrets.secretKeys.lwqlClickhousePassword | default "LWQL_CLICKHOUSE_PASSWORD" -}}
{{- end -}}
{{- end -}}

{{- define "langwatch.lwql.postgresReaderPasswordKey" -}}
{{- if include "langwatch.lwql.passwordsChartOwned" . -}}
LWQL_POSTGRES_READER_PASSWORD
{{- else -}}
{{- .Values.secrets.secretKeys.lwqlPostgresReaderPassword | default "LWQL_POSTGRES_READER_PASSWORD" -}}
{{- end -}}
{{- end -}}

{{- define "langwatch.lwql.accessSecretName" -}}
  {{- printf "%s-lwql-clickhouse-access" (include "langwatch.fullname" .) -}}
{{- end -}}

{{/*
  Name of the chart-owned Secret holding the two LWQL passwords
  (LWQL_CLICKHOUSE_PASSWORD, LWQL_POSTGRES_READER_PASSWORD) when the chart
  generates them (autogen, no existingSecret). It is a pre-install,pre-upgrade,pre-rollback
  hook (templates/lwql-passwords-secret.yaml) so the passwords exist before the
  render Job on a first upgrade, when the app Secret has not yet been healed with
  the keys. sharedEnv resolves the LWQL passwords to this Secret on the autogen
  path, and every consumer (app, workers, render Job) reads them from here.
*/}}
{{- define "langwatch.lwql.passwordSecretName" -}}
  {{- printf "%s-lwql-passwords" (include "langwatch.fullname" .) -}}
{{- end -}}

{{/* The chart-owned app reader Secret (templates/clickhouse/app-reader-secret.yaml). */}}
{{- define "langwatch.clickhouse.appReaderSecretName" -}}
  {{- printf "%s-clickhouse-app-reader" (include "langwatch.fullname" .) -}}
{{- end -}}

{{/* The Secret the reader URLs are read from: the chart's hook Secret, or the operator's. */}}
{{- define "langwatch.clickhouse.appReaderSecret" -}}
{{- if include "langwatch.lwql.passwordsChartOwned" . -}}
{{- include "langwatch.clickhouse.appReaderSecretName" . -}}
{{- else -}}
{{- include "langwatch.lwql.passwordSecret" . -}}
{{- end -}}
{{- end -}}

{{/* The chart-owned app writer Secret (templates/clickhouse/app-writer-secret.yaml). */}}
{{- define "langwatch.clickhouse.appWriterSecretName" -}}
  {{- printf "%s-clickhouse-app-writer" (include "langwatch.fullname" .) -}}
{{- end -}}

{{/* The Secret the writer URL is read from: the chart's hook Secret, or the operator's. */}}
{{- define "langwatch.clickhouse.appWriterSecret" -}}
{{- if include "langwatch.lwql.passwordsChartOwned" . -}}
{{- include "langwatch.clickhouse.appWriterSecretName" . -}}
{{- else -}}
{{- include "langwatch.lwql.passwordSecret" . -}}
{{- end -}}
{{- end -}}

{{/* ClickHouse: Password secret key */}}
{{- define "langwatch.clickhouse.secretKey" -}}
  {{- .Values.clickhouse.auth.secretKeys.passwordKey | default "password" -}}
{{- end -}}

{{/* ============================================================ */}}
{{/* OAuth Provider Env Vars                                      */}}
{{/* ============================================================ */}}

{{/* Map camelCase field names to UPPER_SNAKE env var suffixes */}}
{{- define "langwatch.envSuffix" -}}
  {{- if eq . "clientId" -}}CLIENT_ID
  {{- else if eq . "clientSecret" -}}CLIENT_SECRET
  {{- else if eq . "issuer" -}}ISSUER
  {{- else if eq . "tenantId" -}}TENANT_ID
  {{- end -}}
{{- end -}}

{{/* Emit env var block: secretKeyRef takes precedence, then .value */}}
{{/* Args: dict "envName" <string> "fieldValues" <map with .value and .secretKeyRef> */}}
{{- define "langwatch.secretOrValue" -}}
{{- if .fieldValues.secretKeyRef.name }}
- name: {{ .envName }}
  valueFrom:
    secretKeyRef:
      name: {{ .fieldValues.secretKeyRef.name }}
      key: {{ .fieldValues.secretKeyRef.key }}
{{- else if .fieldValues.value }}
- name: {{ .envName }}
  value: {{ .fieldValues.value | quote }}
{{- end }}
{{- end -}}

{{/*
  Returns "true" when the local-filesystem driver is the ACTIVE stored-objects
  backend (and therefore needs the PVC + volume mount), or empty string when
  it isn't and the PVC must NOT render.

  "Active" means `app.storedObjects.localFilesystem.enabled` is true AND
  `app.dataplane.enabled` is false. When dataplane is enabled, S3/Azure is the
  active backend even if localFilesystem.enabled is still true (the value can
  be on by default — that's intentional for single-replica fallbacks — but
  must NOT cause the chart to mount an RWO PVC into multiple replicas).

  Used by:
    - templates/app/stored-objects-pvc.yaml (gates PVC creation)
    - templates/app/deployment.yaml         (gates volume + mount)

  Without this helper, `--set app.replicaCount=2 --set app.dataplane.enabled=true`
  would still create the RWO PVC and mount it into multiple replicas — only
  one would attach, the others crash-loop (Sergio review 2026-05-20).
*/}}
{{/*
  Worker-pool size for the evaluations service, derived from the CPU the
  container is actually allowed to use.

  The service sizes its gunicorn pool from its own get_cpu_count(), whose
  "Kubernetes" branch reads /sys/fs/cgroup/cpu/cpu.shares — a cgroup **v1**
  path. Every current node runs cgroup v2, where that file does not exist, so
  the lookup raises and it falls through to sched_getaffinity(), which reports
  the NODE's CPU count. A container limited to 500m therefore forks one worker
  per node core: eight on an 8-vCPU node, sixty-four on a 64-vCPU one.

  That matters because the pool is not cheap. Each worker lazily loads its OWN
  copy of every local model it serves (PII detection), so
  resident memory grows by roughly 2.1Gi per worker as traffic round-robins
  across the pool, until every worker holds every model. Measured on a 1-CPU
  container on an 8-vCPU node: 11Gi and still climbing, having OOM-killed at
  the chart's own 8Gi default. Pinned to one worker, the same load holds flat
  at 2.5Gi.

  CPU_COUNT is the env var get_cpu_count() honours before any of that
  detection, so setting it from the limit restores the relationship an operator
  expects: ask for less CPU, get a smaller pool and a smaller footprint.

  Emitted only when the operator has not set CPU_COUNT in extraEnvs, so an
  explicit choice always wins.
*/}}
{{- define "langwatch.langevals.cpuCount" -}}
{{- $cpu := "" -}}
{{- with .Values.langevals.resources -}}
{{- $cpu = (dig "limits" "cpu" (dig "requests" "cpu" "" .) .) -}}
{{- end -}}
{{- $cpu = $cpu | toString -}}
{{- if eq $cpu "" -}}
1
{{- else if hasSuffix "m" $cpu -}}
{{- max 1 (ceil (divf (float64 (trimSuffix "m" $cpu)) 1000.0)) -}}
{{- else -}}
{{- max 1 (ceil (float64 $cpu)) -}}
{{- end -}}
{{- end -}}

{{/* PII_REDACTION_MODEL_ENDPOINT: the chart's Service when piiRedactionModel.enabled,
     else piiRedactionModel.externalEndpoint, else nothing. */}}
{{- define "langwatch.piiRedactionModel.endpoint" -}}
{{- if .Values.piiRedactionModel.enabled -}}
http://{{ .Release.Name }}-pii-redaction-model:{{ .Values.piiRedactionModel.service.port }}
{{- else -}}
{{- .Values.piiRedactionModel.externalEndpoint | default "" | trim -}}
{{- end -}}
{{- end -}}

{{/* The common labels without app.kubernetes.io/name and instance, for a
     component that sets its own: langwatch.labels repeats both keys. */}}
{{- define "langwatch.componentLabels" -}}
{{- toYaml (omit (include "langwatch.labels" . | fromYaml) "app.kubernetes.io/name" "app.kubernetes.io/instance") -}}
{{- end -}}

{{- define "langwatch.storedObjects.localFilesystemIsActive" -}}
{{- if and .Values.app.storedObjects.localFilesystem.enabled (not .Values.app.dataplane.enabled) -}}
true
{{- end -}}
{{- end -}}

{{/*
  Default podAffinity co-locating a pod with the app pod, for consumers of the
  app's RWO stored-objects PVC (workers Deployment, dataset-s3-migration Job).
  An RWO volume attaches to ONE node, so a consumer scheduled on any other node
  sits Pending on a multi-attach error — and local-FS is the chart DEFAULT, so
  a vanilla install on a multi-node cluster would wedge without this. Required
  (not preferred) because landing off-node is never functional. Trivially
  satisfied on the documented single-node/hobby topology. Consumers render it
  only when local-FS is active AND no explicit affinity is set — an operator's
  own workers/datasetS3Migration/global affinity overrides it wholesale (they
  own scheduling then, same override semantics as the coalesce chain).
*/}}
{{- define "langwatch.storedObjects.colocationAffinity" -}}
podAffinity:
  requiredDuringSchedulingIgnoredDuringExecution:
    - labelSelector:
        matchLabels:
          app.kubernetes.io/name: {{ .Release.Name }}-app
          app.kubernetes.io/instance: {{ .Release.Name }}
      topologyKey: kubernetes.io/hostname
{{- end -}}

{{/*
  Shared pod spec for the stored-objects upgrade hook Jobs, up to and including
  the `containers:` key. Both the pre-upgrade and the post-upgrade Job run the
  same image with the same identity, so the parts that are not the script live
  here rather than being written twice.

  automountServiceAccountToken is true on purpose. These Jobs are the only
  workloads in the release that call the Kubernetes API, so they need the token
  global.automountServiceAccountToken withholds from the rest.

  nodeSelector, tolerations, affinity and priorityClassName come from
  global.scheduling so the Jobs land where the rest of the release lands. On a
  cluster whose nodes are tainted or whose workloads carry a required node
  affinity, a hook that ignored them would sit Pending and stall every upgrade.

  global.scheduling.topologySpreadConstraints is deliberately NOT copied. A
  spread constraint describes how the replicas of a service should be
  distributed; on a single-run Job it can only make the pod unschedulable when
  whenUnsatisfiable is DoNotSchedule, which for a fail-closed pre-upgrade hook
  means a blocked upgrade.

  imagePullSecrets are their own value rather than a chart-wide one, because
  these Jobs run under their OWN ServiceAccount. Pull secrets an operator
  attached to the namespace's `default` ServiceAccount, which is what the rest
  of the release uses when global.serviceAccount.create is false, do not reach
  them.

  See templates/app/stored-objects-serialize-upgrade.yaml.
*/}}
{{- define "langwatch.storedObjects.upgradeHookPodSpec" -}}
restartPolicy: Never
serviceAccountName: {{ .Release.Name }}-stored-objects-upgrade
automountServiceAccountToken: true
{{- with .Values.app.storedObjects.localFilesystem.serializeUpgradesPullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.global.scheduling.nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.global.scheduling.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.global.scheduling.affinity }}
affinity:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.global.scheduling.priorityClassName }}
priorityClassName: {{ . | quote }}
{{- end }}
securityContext:
  runAsNonRoot: true
  runAsUser: 65534
  seccompProfile:
    type: RuntimeDefault
containers:
{{- end -}}

{{/*
  The release's stored-objects upgrade fingerprint: a digest of the chart
  version and every value. The workers Deployment carries it as an annotation,
  and the pre-upgrade hook compares the live annotation with the release about
  to be applied. Equal means the sync renders what is already running (Argo CD
  maps these hooks to PreSync and PostSync and runs them on every sync), so no
  pod rolls. The hook also requires both rollouts to be finished before it
  skips, since an equal fingerprint does not prove the last rollout completed.

  Values, not the rendered Deployments: a Deployment cannot hash a manifest
  that carries the hash. Any value change counts as a change, which keeps the
  ordering on every real upgrade at the cost of also running it for a change
  that does not roll a pod.
*/}}
{{- define "langwatch.storedObjects.upgradeFingerprint" -}}
{{- printf "%s|%s|%s" .Chart.Version (.Chart.AppVersion | default "") (toJson .Values) | sha256sum -}}
{{- end -}}

{{- /* Node sizes its heap at about half the memory it sees, so a 4Gi process
       died of heap exhaustion with 2 GiB of its container free. Three quarters
       leaves a quarter outside the heap. Only with a limit (without one the
       percentage is of the node), never beside an operator's NODE_OPTIONS, and
       not when global.nodeHeapCeiling.enabled is false. specs/setup/helm-heap-ceiling.feature */}}
{{- define "langwatch.heapCeilingEnv" -}}
{{- $operatorNodeOptions := false }}
{{- range .extraEnvs }}
{{- if eq (toString .name) "NODE_OPTIONS" }}{{- $operatorNodeOptions = true }}{{- end }}
{{- end }}
{{- $enabled := dig "nodeHeapCeiling" "enabled" true (.global | default dict) }}
{{- if and $enabled (dig "limits" "memory" "" (.resources | default dict)) (not $operatorNodeOptions) }}
- name: NODE_OPTIONS
  value: "--max-old-space-size-percentage=75"
{{- end }}
{{- end }}

{{/* A Kubernetes quantity (250m, 1, 0.5, 4Gi, 512M) as a plain number in base
     units, for comparing two sizes. A values file hands numbers over as floats. */}}
{{- define "langwatch.quantityNumber" -}}
{{- $q := toString . -}}
{{- if not (regexMatch "^[0-9]+(\\.[0-9]+)?([eE][+-]?[0-9]+|m|k|M|G|T|P|Ki|Mi|Gi|Ti|Pi)?$" $q) -}}
{{- fail (printf "%q is not a Kubernetes quantity: use a number, an exponent or an m, k, M, G, T, P, Ki, Mi, Gi, Ti or Pi suffix" $q) -}}
{{- end -}}
{{- $unit := regexFind "[A-Za-z]+$" $q -}}
{{- $multipliers := dict "" 1.0 "m" 0.001 "k" 1000.0 "M" 1000000.0 "G" 1000000000.0 "T" 1000000000000.0 "P" 1000000000000000.0 "Ki" 1024.0 "Mi" 1048576.0 "Gi" 1073741824.0 "Ti" 1099511627776.0 "Pi" 1125899906842624.0 -}}
{{- printf "%f" (mulf (float64 (trimSuffix $unit $q)) (get $multipliers $unit)) -}}
{{- end -}}

{{/* The pre-roll migration Job's resources: app.migrations.resources when set.
     Unset (also under --reuse-values from a release without the key), each
     request and limit is the larger of 250m/2Gi requested, 1/4Gi limit and the
     app's own, so an upgrade never gives the Job less than app.resources did.
     specs/setup/helm-heap-ceiling.feature */}}
{{- define "langwatch.migrationResources" -}}
{{- $own := dig "migrations" "resources" dict .Values.app | default dict -}}
{{- if $own -}}
{{- toYaml $own -}}
{{- else -}}
{{- $app := .Values.app.resources | default dict -}}
{{- $floor := dict "requests" (dict "cpu" "250m" "memory" "2Gi") "limits" (dict "cpu" "1000m" "memory" "4Gi") -}}
{{- $out := dict -}}
{{- range $kind := list "requests" "limits" -}}
{{- $sized := dict -}}
{{- range $resource := list "cpu" "memory" -}}
{{- $pick := index $floor $kind $resource -}}
{{- $candidates := list (dig $kind $resource "" $app) -}}
{{- if eq $kind "limits" -}}{{- $candidates = append $candidates (index $out "requests" $resource) -}}{{- end -}}
{{- range $candidate := $candidates -}}
{{- if and (kindIs "float64" $candidate) (eq $candidate (floor $candidate)) -}}{{- $candidate = printf "%.0f" $candidate -}}{{- else if kindIs "float64" $candidate -}}{{- $candidate = printf "%v" $candidate -}}{{- end -}}
{{- if and (ne (toString $candidate) "") (gt (float64 (include "langwatch.quantityNumber" $candidate)) (float64 (include "langwatch.quantityNumber" $pick))) -}}
{{- $pick = toString $candidate -}}
{{- end -}}
{{- end -}}
{{- $_ := set $sized $resource $pick -}}
{{- end -}}
{{- $_ := set $out $kind $sized -}}
{{- end -}}
{{- toYaml $out -}}
{{- end -}}
{{- end }}

{{/* The worker container: the workers Deployment, or a sidecar in each app pod when workers.enabled is false. */}}
{{- define "langwatch.workersContainer" -}}
- name: {{ .Release.Name }}-workers
  securityContext:
    {{- include "langwatch.containerSecurityContext" (dict "ctx" . "component" .Values.workers) | nindent 4 }}
  image: "{{ .Values.images.app.repository }}:{{ .Values.images.app.tag }}"
  imagePullPolicy: "{{ .Values.images.app.pullPolicy }}"
  workingDir: /app/apps/worker
  command: ['pnpm']
  args: ['run', 'start']
  env:
    {{- include "langwatch.sharedEnv" . | nindent 4 }}
    {{- include "langwatch.privateEndpointsEnv" . | nindent 4 }}
    {{- include "langwatch.shutdownEnv" (dict "component" .Values.workers "name" "workers") | nindent 4 }}
    # See the app deployment — named per role so worker telemetry is
    # separable from the app's.
    - name: OTEL_SERVICE_NAME
      value: {{ .Values.workers.otel.serviceName | default "langwatch-workers" | quote }}
    - name: LANGWATCH_ENDPOINT
      value: {{ .Values.workers.upstreams.langwatch.scheme | default "http" }}://{{ .Values.workers.upstreams.langwatch.name | default (printf "%s-app" .Release.Name) }}:{{ .Values.workers.upstreams.langwatch.port | default 5560 }}
    {{- include "langwatch.heapCeilingEnv" (dict "global" .Values.global "resources" .Values.workers.resources "extraEnvs" (concat (default (list) .Values.app.extraEnvs) (default (list) .Values.workers.extraEnvs))) | nindent 4 }}
    {{- /* Everything the app is given beyond its port and its own address:
           the worker parses the same config over the same modules (Alex,
           2026-09-30), including the Langy pair its turns are dispatched
           with. app.extraEnvs reaches it too, minus any name workers.extraEnvs
           also sets: a duplicate env name breaks `helm upgrade` (strategic
           merge patch refuses it), so the workers value is the only one. */}}
    {{- include "langwatch.processEnv" . | nindent 4 }}
    {{- if and (not .Values.workers.enabled) .Values.app.telemetry.metrics.enabled }}
    # Sidecar: the api in this pod holds 9464, so the worker scrapes on 9465 (SIDECAR-METRICS-9465).
    - name: OTEL_EXPORTER_PROMETHEUS_PORT
      value: "9465"
    {{- end }}
    {{- $workerEnvNames := list }}
    {{- range (default (list) .Values.workers.extraEnvs) }}
    {{- $workerEnvNames = append $workerEnvNames .name }}
    {{- end }}
    {{- range (default (list) .Values.app.extraEnvs) }}
    {{- if not (has .name $workerEnvNames) }}
    {{- toYaml (list .) | nindent 4 }}
    {{- end }}
    {{- end }}
    {{- with .Values.workers.extraEnvs}}
    {{- include "langwatch.assertNoReservedTimeoutEnvs" (dict "envs" . "path" "workers.extraEnvs") }}
    {{- toYaml . | nindent 4 }}
    {{- end }}
  {{- $extraEnvFrom := concat (default (list) .Values.app.extraEnvFrom) (default (list) .Values.workers.extraEnvFrom) }}
  {{- include "langwatch.envFromWithOfflineDefaults" (dict "root" $ "extraEnvFrom" $extraEnvFrom) | nindent 2 }}
  # Probe the worker's HTTP listener (the metrics server port, 2999)
  # rather than just PID 1 liveness — an answered request proves the
  # event loop is turning, which `kill -0 1` cannot tell us.
  #
  # The probe targets /healthz, NOT /metrics. The scrape door is on its
  # own port and opens only with the metrics API key (the default,
  # app.telemetry.metrics.enabled is false, sets none), so a /metrics
  # probe would fail and crash-loop the workers on a stock install. And an httpGet probe cannot read a
  # Secret, so a key delivered via secretKeyRef could never be put in a
  # rendered Authorization header anyway — that install would 401.
  # /healthz is unauthenticated by design and carries no telemetry, so
  # no bearer token is copied into this podspec.
  # See specs/server/worker-liveness-probe.feature.
  #
  # 40 minutes (15s x 160), matching the app: the worker never
  # migrates; its upgrade gate refuses to start until the ledger
  # records this image's steps, and the pre-roll Job's upgrade can take
  # up to ~27 minutes. See the app deployment for why a shorter budget
  # hides the real error.
  startupProbe:
    httpGet:
      path: /healthz
      port: 2999
    failureThreshold: 160
    periodSeconds: 15
    timeoutSeconds: 5
  livenessProbe:
    httpGet:
      path: /healthz
      port: 2999
    periodSeconds: 30
    timeoutSeconds: 5
    failureThreshold: 3
  resources:
    {{- toYaml .Values.workers.resources | nindent 4 }}
  volumeMounts:
    {{- with .Values.workers.extraVolumeMounts}}
    {{- toYaml . | nindent 4 }}
    {{- end }}
    - name: tmp-dir
      mountPath: /tmp
    {{- if eq (include "langwatch.storedObjects.localFilesystemIsActive" .) "true" }}
    # Stored-objects local-FS mount. The off-request normalize job runs
    # HERE (on the worker), so it must read the app's staged upload and
    # write dataset chunks to the SAME PVC the app mounts — not the
    # worker's own ephemeral FS (where `LANGWATCH_LOCAL_STORAGE_PATH`
    # from sharedEnv would otherwise point, and normalize would fail to
    # find the staged file / lose its chunk writes). Renders only when
    # local-FS is the active backend; app + workers share this one RWO
    # PVC, which requires them co-located on a single node — the
    # documented single-replica/hobby topology. Use app.dataplane (S3)
    # for any multi-node deployment.
    - name: stored-objects-data
      mountPath: {{ .Values.app.storedObjects.localFilesystem.path }}
    {{- end }}
{{- end -}}

{{/* Whether the stored-objects upgrade hooks render for this release. */}}
{{- define "langwatch.storedObjects.serializeUpgradesActive" -}}
{{- if and (eq (include "langwatch.storedObjects.localFilesystemIsActive" .) "true") .Values.workers.enabled .Values.app.storedObjects.localFilesystem.serializeUpgrades -}}
true
{{- end -}}
{{- end -}}

{{/*
  Shell functions both stored-objects upgrade hook Jobs use. They read the
  `ns`, `deploy` and `selector` variables the Job's script sets above them.
*/}}
{{- define "langwatch.storedObjects.upgradeHookShellHelpers" -}}
deployment_exists() {
  kubectl -n "$ns" get deployment "$deploy" >/dev/null 2>&1
}

scale_workers() {
  kubectl -n "$ns" patch deployment "$deploy" --subresource=scale --type=merge -p "{\"spec\":{\"replicas\":${1}}}"
}

wait_for_workers_gone() {
  printf 'serialize-upgrade: waiting up to %ss for the %s pods to go away\n' "${1}" "$deploy"
  out=$(kubectl -n "$ns" wait --for=delete pod --selector="$selector" --timeout="${1}s" 2>&1)
  status=$?
  printf '%s\n' "$out"
  [ "$status" -eq 0 ] && return 0
  # kubectl below 1.31 reports an empty selector result as an error. No pods
  # left IS the state this waits for, so it must not read as a failure.
  case "$out" in
    *'no matching resources found'*) return 0 ;;
  esac
  return 1
}
{{- end -}}

{{/*
  The post-upgrade hook's wait for the app rollout. Reads `ns` and `app`.

  It polls rather than calling `kubectl rollout status`, which LISTs
  Deployments. Kubernetes ignores resourceNames on `list`, so `rollout status`
  cannot run under a Role restricted to two Deployments by name, and using it
  would mean granting read access to every Deployment in the namespace. The
  condition below is the one `rollout status` itself applies.

  All four parts are needed to prove the NEW app pod, not the one it replaced,
  is the pod holding the volume:

    observedGeneration >= generation   the controller has seen the new spec
    updatedReplicas    == replicas     every pod asked for is from the new spec
    statusReplicas     == updated      no pod from the old spec is left
    available          >= updated      the new pods are ready

  readyReplicas alone is not enough, and getting that wrong would reintroduce
  the wedge this hook exists to prevent: it counts ready pods across EVERY
  ReplicaSet, so during a kill-then-start rollout there is a window where the
  controller has already recorded the new generation while the still-Ready OLD
  pod satisfies the count. The workers would then come back against the node
  the app is leaving.
*/}}
{{- define "langwatch.storedObjects.upgradeHookAppRolloutHelper" -}}
is_number() {
  case "${1:-}" in
    '' | *[!0-9]*) return 1 ;;
  esac
  return 0
}

app_rollout_done() {
  rollout_done "$app"
}

# Whether the named Deployment has finished rolling out.
rollout_done() {
  # Pipe-separated, not space-separated. A status field that is absent (which
  # is how the API reports zero) renders as nothing, so on whitespace splitting
  # every later field shifts left and is read as the wrong one. With an
  # explicit separator the empty field keeps its place, and an empty field
  # fails is_number below, which reads as "not done yet" and keeps waiting.
  state=$(kubectl -n "$ns" get deployment "${1}" -o jsonpath='{.metadata.generation}|{.status.observedGeneration}|{.spec.replicas}|{.status.updatedReplicas}|{.status.replicas}|{.status.availableReplicas}|' 2>/dev/null)
  old_ifs=$IFS
  IFS='|'
  set -- $state
  IFS=$old_ifs
  # The three status counters default to 0, because the API omits a zero-valued
  # one and an app parked at replicaCount 0 is a finished rollout, not one that
  # never starts. The desired count stays mandatory: with it missing there is
  # nothing to compare against. Defaulting the counters does not weaken the
  # check, since a rollout that has not produced its pods yet reports 0 against
  # a desired count above 0 and still reads as unfinished.
  generation="${1:-}"; observed="${2:-}"; want="${3:-}"; updated="${4:-0}"; current="${5:-0}"; available="${6:-0}"
  is_number "$generation" || return 1
  is_number "$observed" || return 1
  is_number "$want" || return 1
  is_number "$updated" || return 1
  is_number "$current" || return 1
  is_number "$available" || return 1
  [ "$observed" -ge "$generation" ] || return 1
  [ "$updated" -eq "$want" ] || return 1
  [ "$current" -eq "$updated" ] || return 1
  [ "$available" -ge "$updated" ] || return 1
  return 0
}

wait_for_app_rollout() {
  deadline=$(( $(date +%s) + ${1} ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if app_rollout_done; then
      return 0
    fi
    sleep 5
  done
  return 1
}
{{- end -}}

{{/* ClickHouse: Cluster name for the app (only when replicas > 1 or external.cluster set) */}}
{{- define "langwatch.clickhouse.clusterName" -}}
  {{- if .Values.clickhouse.chartManaged -}}
    {{- $chValues := .Values.clickhouse -}}
    {{- if gt ($chValues.replicas | int) 1 -}}
      {{- "langwatch" -}}
    {{- end -}}
  {{- else -}}
    {{- .Values.clickhouse.external.cluster -}}
  {{- end -}}
{{- end -}}

{{/*
  Security contexts: a per-component override LAYERS onto the hardened global
  default. The operator's key wins; every key they do not mention keeps its
  default. Overriding one field is therefore never a way to drop the others.

  Use mustMergeOverwrite, not coalesce: coalesce is all-or-nothing, taking the
  component map whole as soon as it is non-empty, which makes a partial
  override behave as a full replacement. deepCopy because mustMergeOverwrite
  mutates its first argument and .Values.global is shared across every
  component in the release.

  Usage: {{- include "langwatch.podSecurityContext" (dict "ctx" . "component" .Values.app) }}
*/}}
{{- define "langwatch.podSecurityContext" -}}
{{- $global := .ctx.Values.global.podSecurityContext | default dict -}}
{{- /* Three levels, lowest priority first: global, then the component's uid
       "base", then the operator's override.

       `base` USED TO REPLACE global entirely (`.base | default $global`),
       which quietly defeated the whole point of a global default: an operator
       who raised the bar globally — seccompProfile.type: Localhost,
       supplementalGroups, fsGroupChangePolicy — got it on app/workers/nlp/
       langevals while the bundled PostgreSQL and Redis silently stayed on
       whatever `base` happened to name. The two workloads holding data were
       the two exempt from the hardening.

       Now `base` pins ONLY the keys it actually names (the uid the image
       requires, which the datastores cannot change), and every other global
       key survives underneath it.

       To DROP an inherited key rather than change it — e.g. runAsUser on
       OpenShift, where the SCC assigns one from a range — set it to null:
       `postgresql.podSecurityContext.runAsUser: null`. mustMergeOverwrite
       keeps the explicit null, which renders as no value. */ -}}
{{- $override := .component.podSecurityContext | default dict -}}
{{- toYaml (mustMergeOverwrite (deepCopy $global) (.base | default dict) $override) -}}
{{- end -}}

{{- define "langwatch.containerSecurityContext" -}}
{{- $global := .ctx.Values.global.containerSecurityContext | default dict -}}
{{- $override := .component.containerSecurityContext | default dict -}}
{{- toYaml (mustMergeOverwrite (deepCopy $global) $override) -}}
{{- end -}}

{{/*
Ingress: validated + normalised `ingress.blockedPaths`, as a JSON array.
Consume with: {{- $blocked := include "langwatch.ingress.blockedPaths" . | fromJsonArray }}

Validation is security-relevant: a trailing slash, a missing leading slash, a
bare "/" or a non-list value each leave the block rendered but inert. Rejected
here, once, by name, so both consuming templates agree.
*/}}
{{- define "langwatch.ingress.blockedPaths" -}}
  {{- $normalised := list -}}
  {{- $raw := .Values.ingress.blockedPaths -}}
  {{- if $raw -}}
    {{- if not (kindIs "slice" $raw) -}}
      {{- fail (printf "ingress.blockedPaths must be a list, got %s (%v). With --set, a list literal is assigned as a string — use --set-json 'ingress.blockedPaths=[\"/api/internal\"]', or set it in a values file." (kindOf $raw) $raw) -}}
    {{- end -}}
    {{- range $entry := $raw -}}
      {{- $path := toString $entry -}}
      {{- if not (hasPrefix "/" $path) -}}
        {{- fail (printf "ingress.blockedPaths entry %q must be an absolute path beginning with \"/\". As written it renders an Ingress the API server rejects, and blocks nothing in the meantime." $path) -}}
      {{- end -}}
      {{- /* Reject rather than normalise. `trimSuffix "/"` strips exactly ONE
             character, so "/api/internal//" became "/api/internal/" and the
             nested-path guard then compared against a prefix no real request
             path can match — rendering a blackhole rule that blocks nothing
             while an app rule for /api/internal/status out-matched it. Silently
             repairing operator input is what made that reachable; a security
             control should refuse input it cannot interpret exactly. */ -}}
      {{- if ne $path (trim $path) -}}
        {{- fail (printf "ingress.blockedPaths entry %q has leading or trailing whitespace. Kubernetes matches the path literally, so the block would never fire. Remove the whitespace." $path) -}}
      {{- end -}}
      {{- if contains "//" $path -}}
        {{- fail (printf "ingress.blockedPaths entry %q contains an empty path segment (\"//\"). No request path matches it, so the block would render but never fire. Use a single slash between segments." $path) -}}
      {{- end -}}
      {{- if eq $path "/" -}}
        {{- fail "ingress.blockedPaths may not contain \"/\" — that would route the whole site to the blackhole. Block a specific prefix, or set ingress.enabled: false." -}}
      {{- end -}}
      {{- if hasSuffix "/" $path -}}
        {{- fail (printf "ingress.blockedPaths entry %q must not end in a slash — with pathType: Prefix, %q already covers every path beneath it, and the trailing form silently fails to match the prefix itself." $path (trimSuffix "/" $path)) -}}
      {{- end -}}
      {{- $normalised = append $normalised $path -}}
    {{- end -}}
  {{- end -}}
  {{- $normalised | uniq | toJson -}}
{{- end -}}

{{/* Renders terminationGracePeriodSeconds for a Node component, refusing the
     render when it cannot cover that component's shutdown budget.

     Three clocks are derived from one number, shutdownDrainSeconds (D):

       SHUTDOWN_DRAIN_TIMEOUT_MS    = D         the queue stops waiting for
                                                in-flight jobs here
                                                (packages/process-stores/src/config-owner.ts)
       PROCESS_SHUTDOWN_DEADLINE_MS = D + 20s   the process force-exits here
                                                (packages/process/src/config.ts)
       required grace               = D + 30s   the kubelet SIGKILLs here

     The 20s above the drain pays for App.close (5s) and process teardown
     (15s). The 10s between the deadline and the grace period covers the signal-to-handler gap and lets the
     overrun log line ship before the process dies. The workers Deployment
     once ran on the k8s default of 30s, which a 25s drain plus teardown does
     not fit inside; the kubelet answered with SIGKILL mid-drain, severing
     in-flight ClickHouse statements and producing `Broken pipe ...
     ParallelFormattingOutputFormat` on the server. See
     specs/background/worker-graceful-shutdown.feature.

     Validated rather than derived, matching the gateway subchart: an operator
     draining behind a slow load balancer wants a wider margin than a formula
     would pick, so the number stays theirs to set. The chart only refuses to
     install a release the kubelet would kill mid-drain. */}}
{{/* The process side of the same number the pod is sized for.

     Emitted per component rather than in sharedEnv because app and workers
     each carry their own shutdownDrainSeconds, and a process told a deadline
     its pod was not sized for is exactly the drift this pair exists to
     prevent: the kubelet SIGKILLs a drain the process still believes it has
     time for. One value in values.yaml drives both. */}}
{{/* Reads a whole-second count, refusing anything that is not one.

     `int` is the trap this exists for: it silently yields 0 for a value Helm
     kept as a string, which `--set-string x=abc` and `--set x=25.9` both
     produce. A zero drain then renders a deadline of bare slack while ALSO collapsing
     the required grace period to the bare margin, so the guard below happily
     passes and the release installs looking correct. A silent 0 is the worst
     of both: the render says fine and the fleet does not come up. */}}
{{- define "langwatch.positiveSeconds" -}}
{{/* Presence, not truthiness. Helm's `default` treats 0 as empty, so a
     deliberate `shutdownDrainSeconds: 0` would be silently rewritten to the
     default — an operator asking for immediate kills would instead get the
     full wait on every delete, with nothing to tell them why. Only an ABSENT
     (nil) value falls back; an explicit 0 reaches the check below and is
     refused. */}}
{{- $raw := .value -}}
{{- if kindIs "invalid" $raw -}}
{{- $raw = .fallback -}}
{{- end -}}
{{- $s := toString $raw -}}
{{- if not (regexMatch "^[1-9][0-9]*$" $s) -}}
{{- fail (printf "%s must be a whole number of seconds greater than zero, got %q. Helm keeps a quoted or fractional value as a string and `int` turns it into 0, which would render a zero shutdown budget and crashloop the pod." .name $s) -}}
{{- end -}}
{{- $s -}}
{{- end -}}

{{/* The env the app and the workers share beyond sharedEnv: both processes parse
     one config over the same module list, so the workers get everything the app
     gets except API_PORT, LANGWATCH_ENDPOINT and the telemetry name (Alex,
     2026-09-30). tests/env-contract.mjs asserts the parity. */}}
{{- define "langwatch.processEnv" }}
{{- with .Values.app.trustedProxyAddresses }}
- name: TRUSTED_PROXY_ADDRESSES
  value: {{ . | quote }}
{{- end }}
{{- if .Values.app.trustCloudflareClientIp }}
- name: TRUST_CLOUDFLARE_CLIENT_IP
  value: "true"
{{- end }}
{{- if eq (toString .Values.app.internalRoutesPrivateNetworkOnly) "false" }}
- name: INTERNAL_ROUTES_PRIVATE_NETWORK_ONLY
  value: "false"
{{- end }}
{{- with .Values.app.internalRoutesExtraNetworks }}
- name: INTERNAL_ROUTES_EXTRA_NETWORKS
  value: {{ . | quote }}
{{- end }}
{{- with .Values.app.internalRoutesNetworks }}
- name: INTERNAL_ROUTES_NETWORKS
  value: {{ . | quote }}
{{- end }}

# Content-hashed asset base (ADR-086). Empty by default → assets are
# served same-origin from the pod. Set to a commit-prefixed CDN base
# so a rolling deploy never strands a browser on a stale-chunk 404.
{{- if .Values.app.assetBase }}
- name: LANGWATCH_ASSET_BASE
  value: {{ .Values.app.assetBase | quote }}
{{- end }}

# AI Gateway virtual-key pepper (control-plane only).
# The gateway pod must NEVER receive this value — it is used here
# by @langwatch/gateway-process to hash incoming virtual-key
# plaintext against the stored digest.
{{- if .Values.app.virtualKeyPepper.secretKeyRef.name }}
- name: LW_VIRTUAL_KEY_PEPPER
  valueFrom:
    secretKeyRef:
      name: {{ .Values.app.virtualKeyPepper.secretKeyRef.name }}
      key: {{ .Values.app.virtualKeyPepper.secretKeyRef.key }}
{{- else if .Values.secrets.existingSecret }}
- name: LW_VIRTUAL_KEY_PEPPER
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secrets.existingSecret }}
      key: {{ .Values.secrets.secretKeys.virtualKeyPepper | default "virtualKeyPepper" }}
{{- else if .Values.autogen.enabled }}
- name: LW_VIRTUAL_KEY_PEPPER
  valueFrom:
    secretKeyRef:
      name: {{ include "langwatch.appSecretName" . }}
      key: virtualKeyPepper
{{- end }}

# AI Gateway shared auth — HMAC internal-call signing + per-request
# JWT issuance. langwatch-app and the gateway pod mount these from
# the SAME Secret (the app Secret — secrets.existingSecret when
# operator-provided, autogen.secretNames.app when chart-rendered).
# Rotating either value requires rolling both Deployments.
{{- if .Values.gateway.chartManaged }}
- name: LW_GATEWAY_INTERNAL_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ include "langwatch.appSecretName" . }}
      key: {{ include "langwatch.gatewayInternalSecretKey" . }}
- name: LW_GATEWAY_JWT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ include "langwatch.appSecretName" . }}
      key: {{ include "langwatch.gatewayJwtSecretKey" . }}
{{- with ((.Values.gateway).secrets).internalSecretPreviousKey }}
# Also accepted on the internal door while the internal secret rotates.
- name: LW_GATEWAY_INTERNAL_SECRET_PREVIOUS
  valueFrom:
    secretKeyRef:
      name: {{ include "langwatch.appSecretName" $ }}
      key: {{ . }}
{{- end }}
{{- end }}

{{- if (index .Values "langyagent").chartManaged }}
# Langy agent pod. The app POSTs chats to LANGY_AGENT_URL with
# LANGY_INTERNAL_SECRET as the Bearer token; the agent verifies it
# against the same Secret. Subchart values key read via index (aliased subchart).
- name: LANGY_AGENT_URL
  value: {{ (index .Values "langyagent").controlPlane.agentUrl | default (printf "http://%s-langyagent:80" .Release.Name) | quote }}
- name: LANGY_INTERNAL_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ (index .Values "langyagent").secrets.existingSecretName | default (include "langwatch.appSecretName" .) }}
      key: {{ (index .Values "langyagent").secrets.internalSecretKey | default "LANGY_INTERNAL_SECRET" }}
{{- with (index .Values "langyagent").secrets.internalSecretPreviousKey }}
# Also accepted on Langy's internal routes while the secret rotates.
- name: LANGY_INTERNAL_SECRET_PREVIOUS
  valueFrom:
    secretKeyRef:
      name: {{ (index $.Values "langyagent").secrets.existingSecretName | default (include "langwatch.appSecretName" $) }}
      key: {{ . }}
{{- end }}
{{- include "langwatch.langyCallbackUrlEnv" . | nindent 0 }}
{{- end }}
{{- /* Strict PII analysis goes to this model; unset, it stays on the rule-based check.
       Only the app and workers call it, so it is not in sharedEnv. */}}
{{- with (include "langwatch.piiRedactionModel.endpoint" .) }}
- name: PII_REDACTION_MODEL_ENDPOINT
  value: {{ . | quote }}
{{- end }}
{{- /* Langy's rollout flag is SYSTEM-scoped and defaults off, because
       the hosted product opens it one cohort at a time. A self-hosted
       install has a single cohort — the people who installed it — so
       deploying the agent and then finding no assistant anywhere in
       the product is a dead end whose only lever is an internal ops
       screen. Deploying the pod IS the decision to enable it; the
       operator keeps the staged path by setting
       langyagent.enableForAllUsers=false, which hands authority back
       to the flag store (/ops/feature-flags). Operator-forced flags
       are joined with it, never clobbered by it. */}}
{{- $forcedFlags := list }}
{{- with .Values.app.featureFlagForceEnable }}
{{- $forcedFlags = append $forcedFlags . }}
{{- end }}
{{- if and (index .Values "langyagent").chartManaged (index .Values "langyagent").enableForAllUsers }}
{{- $forcedFlags = append $forcedFlags "release_langy_enabled" }}
{{- end }}
{{- /* Configuring a PII redaction model is the decision to use it, as for
       Langy. Its price is the server's rule: never priced on self-hosted. */}}
{{- if include "langwatch.piiRedactionModel.endpoint" . }}
{{- $forcedFlags = append $forcedFlags "release_pii_redaction_model_enabled" }}
{{- end }}
{{- if $forcedFlags }}
- name: FEATURE_FLAG_FORCE_ENABLE
  value: {{ join "," $forcedFlags | quote }}
{{- end }}

# LW_GATEWAY_PUBLIC_URL — the externally-reachable AI Gateway URL
# the control plane hands to CLI users (langwatch claude/codex/
# cursor) at login. Without it the CLI falls back to
# http://localhost:5563, which a developer laptop can't reach
# against a remote cluster. Prefer the explicit gateway.publicUrl
# knob; otherwise derive it from ingress.gateway.host when the
# app Ingress publishes the gateway.
{{- $gwPublic := .Values.gateway.publicUrl | default "" }}
{{- if not $gwPublic }}
{{- $gwRoute := (.Values.ingress | default dict).gateway | default dict }}
{{- $gwHost := $gwRoute.host | default "" }}
{{- if and .Values.ingress.enabled $gwHost }}
{{- $scheme := "http" }}
{{- if ($gwRoute.tls | default dict).secretName }}{{- $scheme = "https" }}{{- end }}
{{- $gwPublic = printf "%s://%s" $scheme $gwHost }}
{{- end }}
{{- end }}
{{- if $gwPublic }}
- name: LW_GATEWAY_PUBLIC_URL
  value: {{ $gwPublic | quote }}
{{- end }}

{{- /* LW_GATEWAY_BASE_URL — where the CONTROL PLANE itself reaches the
       gateway, over cluster DNS. Distinct from the public URL above,
       which is what browsers and laptops use: an install with no
       gateway ingress (the common self-hosted shape) has no public URL
       at all, and the control plane still has to reach the gateway.
       Langy needs it to mint the worker's virtual key, and without it
       the assistant refuses every turn with a credential-resolution
       error naming this variable. */}}
{{- include "langwatch.gatewayBaseUrlEnv" . | nindent 0 }}
{{- include "langwatch.gatewayControlPlaneUrlEnv" . | nindent 0 }}

# Auth configuration (NEXTAUTH_SECRET lives in sharedEnv —
# every app-image consumer needs it, see _helpers.tpl).
# AUTH_PROVIDER is the app's supported name for this setting;
# the values key keeps its NextAuth-era path for compatibility.
# An operator who selects the provider in app.extraEnvs, under
# either name, owns the setting: rendering AUTH_PROVIDER from the
# values key would outrank a NEXTAUTH_PROVIDER there and silently
# put an SSO install into email mode.
{{- $providerFromExtraEnvs := false }}
{{- range .Values.app.extraEnvs }}
{{- if has (toString .name) (list "AUTH_PROVIDER" "NEXTAUTH_PROVIDER") }}
{{- $providerFromExtraEnvs = true }}
{{- end }}
{{- end }}
{{- if not $providerFromExtraEnvs }}
- name: AUTH_PROVIDER
  value: {{ .Values.app.nextAuth.provider | quote }}
{{- end }}

# Self sign-up restrictions. Rendered only when set away from the
# default, so an upgrade that changes no value adds no variable.
{{- with .Values.app.signUp }}
{{- if and .mode (ne (toString .mode) "open") }}
- name: SIGN_UP_MODE
  value: {{ .mode | quote }}
{{- end }}
{{- if .allowedDomains }}
- name: SIGN_UP_ALLOWED_DOMAINS
  value: {{ join "," .allowedDomains | quote }}
{{- end }}
{{- end }}

# NextAuth - SSO OAuth providers (auth0, azureAd, claude, cognito,
# github, gitlab, google, okta, onelogin, oidc).
# These are this chart's values keys, which map to env prefixes; the
# provider id the app selects on is app.nextAuth.provider.
{{- $oauthProviders := list
  (dict "key" "auth0"    "prefix" "AUTH0"    "fields" (list "clientId" "clientSecret" "issuer"))
  (dict "key" "azureAd"  "prefix" "AZURE_AD" "fields" (list "clientId" "clientSecret" "tenantId"))
  (dict "key" "claude"   "prefix" "CLAUDE"   "fields" (list "clientId" "clientSecret"))
  (dict "key" "cognito"  "prefix" "COGNITO"  "fields" (list "clientId" "clientSecret" "issuer"))
  (dict "key" "github"   "prefix" "GITHUB"   "fields" (list "clientId" "clientSecret"))
  (dict "key" "gitlab"   "prefix" "GITLAB"   "fields" (list "clientId" "clientSecret"))
  (dict "key" "google"   "prefix" "GOOGLE"   "fields" (list "clientId" "clientSecret"))
  (dict "key" "okta"     "prefix" "OKTA"     "fields" (list "clientId" "clientSecret" "issuer"))
  (dict "key" "onelogin" "prefix" "ONELOGIN" "fields" (list "clientId" "clientSecret" "issuer"))
  (dict "key" "oidc"     "prefix" "OIDC"     "fields" (list "clientId" "clientSecret" "issuer"))
}}
{{- range $provider := $oauthProviders }}
{{- $providerValues := index $.Values.app.nextAuth.providers $provider.key }}
{{- range $field := $provider.fields }}
{{- $fieldValues := index $providerValues $field }}
{{- $envName := printf "%s_%s" $provider.prefix (include "langwatch.envSuffix" $field) }}
{{- include "langwatch.secretOrValue" (dict "envName" $envName "fieldValues" $fieldValues) | nindent 0 }}
{{- end }}
{{- end }}
{{- end }}

{{- define "langwatch.shutdownEnv" -}}
{{- $drain := include "langwatch.positiveSeconds" (dict "name" (printf "%s.shutdownDrainSeconds" .name) "value" .component.shutdownDrainSeconds "fallback" 25) -}}
{{/* extraEnvs renders after this block, and the kubelet takes the LAST
     duplicate, so setting either variable there silently wins over the value
     the pod was sized for. Set shutdownDrainSeconds instead; it moves all
     three clocks. */}}
{{- range (default (list) .component.extraEnvs) -}}
{{- if has .name (list "SHUTDOWN_DRAIN_TIMEOUT_MS" "PROCESS_SHUTDOWN_DEADLINE_MS") -}}
{{- fail (printf "%s must not be set through extraEnvs. It would override the shutdown budget the pod's terminationGracePeriodSeconds was sized for, and the kubelet would SIGKILL a drain the process still thinks it has time for. Set shutdownDrainSeconds instead, which moves the drain, the process deadline and the grace period together." .name) -}}
{{- end -}}
{{- end -}}
- name: SHUTDOWN_DRAIN_TIMEOUT_MS
  value: {{ mul (int $drain) 1000 | quote }}
- name: PROCESS_SHUTDOWN_DEADLINE_MS
  value: {{ mul (add (int $drain) 20) 1000 | quote }}
{{- end -}}

{{- define "langwatch.terminationGracePeriod" -}}
{{- $component := .component -}}
{{- $drain := int (include "langwatch.positiveSeconds" (dict "name" (printf "%s.shutdownDrainSeconds" .name) "value" $component.shutdownDrainSeconds "fallback" 25)) -}}
{{- $required := add $drain 30 -}}
{{- $granted := int (include "langwatch.positiveSeconds" (dict "name" (printf "%s.terminationGracePeriodSeconds" .name) "value" $component.terminationGracePeriodSeconds "fallback" $required)) -}}
{{- if lt $granted $required -}}
{{- fail (printf "%s.terminationGracePeriodSeconds is %d, too short for a %ds shutdown drain: App.close adds 5s, process teardown 15s and the kubelet 10s of slack, so it needs at least %d. Raise it to %d or more, or lower %s.shutdownDrainSeconds." .name $granted $drain $required $required .name) -}}
{{- end -}}
{{- $granted -}}
{{- end -}}

{{/*
ServiceAccount name for the first-party workloads that touch object storage
(app and workers). The cron pods never name it — see the comment in
cronjobs/cronjobs.yaml.

Explicit name wins; otherwise the release name when we create one; otherwise
empty, which callers treat as "omit serviceAccountName and use `default`".
*/}}
{{- define "langwatch.serviceAccountName" -}}
{{- if ((.Values.global).serviceAccount).name -}}
{{- ((.Values.global).serviceAccount).name -}}
{{- else if ((.Values.global).serviceAccount).create -}}
{{- .Release.Name -}}
{{- end -}}
{{- end }}

{{/*
Pod labels that activate cloud workload identity.

Azure's admission webhook only mutates pods carrying
`azure.workload.identity/use: "true"` — without it the projected federated
token is never injected, the pod boots healthy, and every storage write then
fails at runtime claiming the cluster is misconfigured. Rendering the label
from the same value that selects the auth mode keeps those two facts from
drifting apart.

Renders nothing unless the azureBlob provider is active in workloadIdentity
mode, so no other install gains a label.
*/}}
{{- define "langwatch.cloudIdentityPodLabels" -}}
{{- $dp := .Values.app.dataplane | default dict -}}
{{/* legacyAzureRead counts as "Azure is in use": after an Azure->S3 migration
     the active provider is awsS3, but the pod still resolves reads of
     historical azure-blob:// objects and so still needs an injected token.
     Gating on the active provider alone stranded exactly those objects. */}}
{{- if and $dp.enabled (or (eq ($dp.provider | default "") "azureBlob") $dp.legacyAzureRead) -}}
{{- $azure := (($dp.providers | default dict).azureBlob | default dict) -}}
{{- if eq ($azure.authMode | default "sharedKey") "workloadIdentity" -}}
azure.workload.identity/use: "true"
{{- end -}}
{{- end -}}
{{- end }}

{{/*
PodDisruptionBudget pass-through: whether to render it, and a refusal for a
budget that blocks node drains.

Prints "true" when the component runs more than one pod. A budget over a
single pod can never let a drain evict it, so node upgrades and autoscaler
scale-downs hang; the PDB is skipped there. With more pods, a budget that
leaves none evictable (minAvailable that resolves to replicaCount or more,
or maxUnavailable that resolves to 0; percentages round up as in Kubernetes) is refused, since it hangs drains the same way and
admission policies reject it.

Usage: {{- if include "langwatch.pdbRenders" (dict "name" "app" "spec" .Values.app.podDisruptionBudget "replicas" .Values.app.replicaCount) }}
*/}}
{{- define "langwatch.pdbRenders" -}}
{{- $spec := .spec | default dict -}}
{{- $replicas := int (.replicas | default 1) -}}
{{- if and $spec (gt $replicas 1) -}}
  {{- $min := get $spec "minAvailable" -}}
  {{- $max := get $spec "maxUnavailable" -}}
  {{- if and (hasKey $spec "minAvailable") (ne (toString $min) "") -}}
    {{- if ge (include "langwatch.pdbPods" (dict "value" $min "replicas" $replicas) | int) $replicas -}}
      {{- fail (printf "%s.podDisruptionBudget.minAvailable is %v with replicaCount %d, so no pod may ever be evicted and every node drain hangs. Use a value that keeps fewer than %d pods required, or maxUnavailable: 1." .name $min $replicas $replicas) -}}
    {{- end -}}
  {{- end -}}
  {{- if and (hasKey $spec "maxUnavailable") (ne (toString $max) "") -}}
    {{- if lt (include "langwatch.pdbPods" (dict "value" $max "replicas" $replicas) | int) 1 -}}
      {{- fail (printf "%s.podDisruptionBudget.maxUnavailable is %v, so no pod may ever be evicted and every node drain hangs. Use 1 or more." .name $max) -}}
    {{- end -}}
  {{- end -}}
true
{{- end -}}
{{- end -}}

{{/*
A PodDisruptionBudget field as a pod count, the way Kubernetes resolves it:
an integer as written, a percentage of `replicas` rounded up (Kubernetes
rounds both minAvailable and maxUnavailable percentages up).
Usage: {{ include "langwatch.pdbPods" (dict "value" $v "replicas" $replicas) | int }}
*/}}
{{- define "langwatch.pdbPods" -}}
{{- $v := toString .value -}}
{{- if hasSuffix "%" $v -}}
{{- $pct := int (trimSuffix "%" $v) -}}
{{- div (add (mul $pct (int .replicas)) 99) 100 -}}
{{- else -}}
{{- int $v -}}
{{- end -}}
{{- end -}}

{{/* Offline defaults: environment variables that switch off a third-party
     call a library would otherwise make at runtime (Prisma's checkpoint, the
     voice cloudflared quick tunnel, RAGAS analytics), so a default install
     calls LangWatch only for the license sync and the usage report. They live
     in one ConfigMap that each workload lists FIRST in envFrom. Kubernetes
     lets a later envFrom source beat an earlier one and any env entry beat
     every envFrom source, so a value an operator sets in extraEnvs or
     extraEnvFrom (a Secret or ConfigMap) always wins over the default. */}}
{{- define "langwatch.offlineDefaultsName" -}}
{{ include "langwatch.fullname" . }}-offline-defaults
{{- end }}

{{/* The envFrom block for a workload: the offline defaults, then the
     operator's own sources. Takes (dict "root" $ "extraEnvFrom" <list>). */}}
{{- define "langwatch.envFromWithOfflineDefaults" -}}
envFrom:
  - configMapRef:
      name: {{ include "langwatch.offlineDefaultsName" .root }}
{{- with .extraEnvFrom }}
{{ toYaml . | indent 2 }}
{{- end }}
{{- end }}

{{/* Redis --maxmemory in bytes: redis.master.maxmemory when set, else half of
     redis.master.resources.limits.memory, so a snapshot's copied pages still
     fit under the container limit. Renders nothing with no limit and no
     override; a numeric 0 still counts as set. Accepts bytes, k/M/G/T, Ki/Mi/Gi/Ti.
     A values file hands numbers over as floats, printed as whole bytes. */}}
{{- define "langwatch.redisMaxmemory" -}}
{{- $override := "" -}}
{{- if hasKey .Values.redis.master "maxmemory" -}}{{- $override = .Values.redis.master.maxmemory -}}{{- end -}}
{{- if kindIs "invalid" $override -}}{{- $override = "" -}}{{- end -}}
{{- if kindIs "float64" $override -}}{{- $override = printf "%.0f" $override -}}{{- end -}}
{{- $override = toString $override -}}
{{- $limit := dig "limits" "memory" "" (.Values.redis.master.resources | default dict) -}}
{{- if kindIs "float64" $limit -}}{{- $limit = printf "%.0f" $limit -}}{{- end -}}
{{- $limit = toString $limit -}}
{{- $source := ternary $override $limit (ne $override "") -}}
{{- if ne $source "" -}}
{{- if not (regexMatch "^[0-9]+(\\.[0-9]+)?(Ki|Mi|Gi|Ti|k|M|G|T)?$" $source) -}}
{{- fail (printf "redis.master memory %q is not a size: use bytes or a k, M, G, T, Ki, Mi, Gi or Ti suffix" $source) -}}
{{- end -}}
{{- $unit := regexFind "[A-Za-z]+$" $source -}}
{{- $multipliers := dict "" 1.0 "k" 1000.0 "M" 1000000.0 "G" 1000000000.0 "T" 1000000000000.0 "Ki" 1024.0 "Mi" 1048576.0 "Gi" 1073741824.0 "Ti" 1099511627776.0 -}}
{{- $bytes := mulf (float64 (trimSuffix $unit $source)) (get $multipliers $unit) -}}
{{- if eq $override "" -}}{{- $bytes = divf $bytes 2.0 -}}{{- end -}}
{{- printf "%d" (int64 (floor $bytes)) -}}
{{- end -}}
{{- end }}

{{/* "true" when an NLP service answers: this chart's own, or one app.upstreams.nlp points at.
     Else no address is given to anyone, so the app sees that none is configured: LLM judges say
     so in their error and topic clustering stays on langevals. */}}
{{- define "langwatch.nlpServiceConfigured" -}}
{{- $nlp := .Values.app.upstreams.nlp -}}
{{- if or .Values.langwatch_nlp.enabled $nlp.name (ne (toString ($nlp.port | default 5561)) "5561") (ne ($nlp.scheme | default "http") "http") -}}
true
{{- end -}}
{{- end }}

{{/* Whether the NLP service, where evaluators run, refuses private addresses:
     its extraEnvs entry beats its security value. */}}
{{- define "langwatch.nlp.blockLocalHTTPCalls" -}}
{{- $block := toString .Values.langwatch_nlp.security.blockLocalHTTPCalls -}}
{{- range .Values.langwatch_nlp.extraEnvs -}}
{{- if eq .name "BLOCK_LOCAL_HTTP_CALLS" -}}{{- $block = ternary "false" "true" (eq (lower (toString .value)) "false") -}}{{- end -}}
{{- end -}}
{{- ternary "false" "true" (has $block (list "false" "" "<nil>")) -}}
{{- end }}

{{/* Private hosts the NLP service may reach while it blocks the rest, comma separated. */}}
{{- define "langwatch.nlp.allowedProxyHosts" -}}
{{- $hosts := .Values.langwatch_nlp.security.allowedProxyHosts | default list -}}
{{- range .Values.langwatch_nlp.extraEnvs -}}
{{- if and (eq .name "ALLOWED_PROXY_HOSTS") .value -}}{{- $hosts = splitList "," (toString .value) -}}{{- end -}}
{{- end -}}
{{- join "," $hosts -}}
{{- end }}

{{/* Whether langevals refuses private addresses. Its own setting wins; left
     unset, it follows langwatch_nlp, and an app that blocks them itself
     through app.extraEnvs. */}}
{{- define "langwatch.langevals.blockLocalHTTPCalls" -}}
{{- $own := .Values.langevals.security.blockLocalHTTPCalls -}}
{{- $block := include "langwatch.nlp.blockLocalHTTPCalls" . -}}
{{- if not (kindIs "invalid" $own) -}}
{{- $block = toString $own -}}
{{- else -}}
{{- range .Values.app.extraEnvs -}}
{{- if and (eq .name "BLOCK_LOCAL_HTTP_CALLS") (ne (lower (toString .value)) "false") -}}{{- $block = "true" -}}{{- end -}}
{{- end -}}
{{- end -}}
{{- ternary "false" "true" (has $block (list "false" "" "<nil>")) -}}
{{- end }}

{{/* Private hosts langevals may reach while it blocks the rest: its own list
     and langwatch_nlp's, or the entry in its extraEnvs, comma separated. */}}
{{- define "langwatch.langevals.allowedProxyHosts" -}}
{{- $nlp := include "langwatch.nlp.allowedProxyHosts" . | splitList "," | compact -}}
{{- concat (.Values.langevals.security.allowedProxyHosts | default list) $nlp | uniq | join "," -}}
{{- end }}

{{/* Hosts langevals allows and the NLP service does not, comma separated: evaluators run on
     the NLP service, so they lose these hosts while it blocks private addresses. */}}
{{- define "langwatch.langevals.hostsMissingOnNlp" -}}
{{- $own := .Values.langevals.security.allowedProxyHosts | default list -}}
{{- range .Values.langevals.extraEnvs -}}
{{- if and (eq .name "ALLOWED_PROXY_HOSTS") .value -}}{{- $own = splitList "," (toString .value) -}}{{- end -}}
{{- end -}}
{{- $nlp := include "langwatch.nlp.allowedProxyHosts" . | lower | nospace | splitList "," -}}
{{- $missing := list -}}
{{- range $own -}}
{{- $host := trim (toString .) -}}
{{- if and $host (not (has (lower $host) $nlp)) -}}{{- $missing = append $missing $host -}}{{- end -}}
{{- end -}}
{{- $missing | uniq | join ", " -}}
{{- end }}

{{/* The NLP service URL. The app calls it, and langevals derives the one engine
     proxy it may route a call through from it (ADR-203), so both read this. */}}
{{- define "langwatch.nlpServiceUrl" -}}
{{ .Values.app.upstreams.nlp.scheme | default "http" }}://{{ .Values.app.upstreams.nlp.name | default (printf "%s-langwatch-nlp" .Release.Name) }}:{{ .Values.app.upstreams.nlp.port | default 5561 }}
{{- end }}
