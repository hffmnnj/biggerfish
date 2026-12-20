export type EvalCaseKind = "exact-lookup" | "answer-intent";

export type TargetMatcher =
  | { readonly type: "exact"; readonly url: string }
  | { readonly type: "path-prefix"; readonly url: string };

export interface EvalTarget {
  readonly label: string;
  readonly matcher: TargetMatcher;
  readonly note?: string;
}

export interface EvalCase {
  readonly id: string;
  readonly query: string;
  readonly purpose?: string;
  readonly kind: EvalCaseKind;
  readonly domain: string;
  readonly target: EvalTarget;
  readonly note?: string;
}

/**
 * Predeclared held-out public queries. None are copied from scripts/demo.ts.
 * Each query has one accepted public target so the suite stays deterministic;
 * this is a retrieval proxy, not an exhaustive answer-quality rubric.
 */
export const EVAL_CASES: readonly EvalCase[] = [
  {
    id: "mdn-urlsearchparams-get",
    query: "URLSearchParams.get() MDN documentation",
    kind: "exact-lookup",
    domain: "web-platform",
    target: {
      label: "MDN URLSearchParams.get reference",
      matcher: { type: "exact", url: "https://developer.mozilla.org/en-US/docs/Web/API/URLSearchParams/get" },
    },
  },
  {
    id: "python-dataclasses-field",
    query: "Python dataclasses field default_factory documentation",
    kind: "exact-lookup",
    domain: "python",
    target: {
      label: "Python dataclasses documentation",
      matcher: { type: "exact", url: "https://docs.python.org/3/library/dataclasses.html" },
      note: "Page-level target; the field anchor is not required.",
    },
  },
  {
    id: "git-gitignore-patterns",
    query: "git gitignore pattern format documentation",
    kind: "exact-lookup",
    domain: "git",
    target: {
      label: "Git gitignore documentation",
      matcher: { type: "exact", url: "https://git-scm.com/docs/gitignore" },
    },
  },
  {
    id: "rfc9110-retry-after",
    query: "RFC 9110 Retry-After header field",
    kind: "exact-lookup",
    domain: "http-standards",
    target: {
      label: "RFC 9110 HTTP Semantics",
      matcher: { type: "exact", url: "https://www.rfc-editor.org/rfc/rfc9110.html#field.retry-after" },
      note: "Matches the RFC page; the section fragment is ignored.",
    },
  },
  {
    id: "postgres-alter-table-add-column",
    query: "PostgreSQL ALTER TABLE ADD COLUMN IF NOT EXISTS documentation",
    purpose: "Find the PostgreSQL ALTER TABLE reference for adding a column conditionally",
    kind: "exact-lookup",
    domain: "postgresql",
    target: {
      label: "PostgreSQL ALTER TABLE reference",
      matcher: { type: "exact", url: "https://www.postgresql.org/docs/current/sql-altertable.html" },
    },
  },
  {
    id: "kubernetes-liveness-probe-httpget",
    query: "Kubernetes livenessProbe httpGet documentation",
    kind: "exact-lookup",
    domain: "kubernetes",
    target: {
      label: "Kubernetes liveness/readiness/startup probes guide",
      matcher: { type: "exact", url: "https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/" },
    },
  },
  {
    id: "rust-arc-docs",
    query: "Rust std::sync::Arc documentation",
    kind: "exact-lookup",
    domain: "rust",
    target: {
      label: "Rust std::sync::Arc reference",
      matcher: { type: "exact", url: "https://doc.rust-lang.org/std/sync/struct.Arc.html" },
    },
  },
  {
    id: "go-http-server-shutdown",
    query: "Go net/http Server.Shutdown documentation",
    kind: "exact-lookup",
    domain: "go",
    target: {
      label: "Go net/http package reference",
      matcher: { type: "exact", url: "https://pkg.go.dev/net/http#Server.Shutdown" },
      note: "Matches the net/http package page; the method anchor is not required.",
    },
  },
  {
    id: "bash-set-pipefail-manual",
    query: "Bash set builtin pipefail option manual",
    kind: "exact-lookup",
    domain: "shell",
    target: {
      label: "GNU Bash The Set Builtin manual",
      matcher: { type: "exact", url: "https://www.gnu.org/software/bash/manual/html_node/The-Set-Builtin.html" },
    },
  },
  {
    id: "curl-resolve-option",
    query: "curl --resolve option documentation",
    purpose: "Find curl's manual page for forcing a hostname to resolve to a specific address",
    kind: "exact-lookup",
    domain: "http-clients",
    target: {
      label: "curl command-line manual",
      matcher: { type: "exact", url: "https://curl.se/docs/manpage.html#--resolve" },
      note: "Matches curl's manual page; the option fragment is ignored.",
    },
  },
  {
    id: "nginx-client-max-body-size",
    query: "nginx client_max_body_size directive documentation",
    kind: "exact-lookup",
    domain: "web-servers",
    target: {
      label: "nginx ngx_http_core_module reference",
      matcher: { type: "exact", url: "https://nginx.org/en/docs/http/ngx_http_core_module.html#client_max_body_size" },
      note: "Matches the module reference page; the directive fragment is ignored.",
    },
  },
  {
    id: "sqlite-json-each",
    query: "SQLite json_each function documentation",
    kind: "exact-lookup",
    domain: "sqlite",
    target: {
      label: "SQLite JSON functions documentation",
      matcher: { type: "exact", url: "https://www.sqlite.org/json1.html" },
    },
  },
  {
    id: "terraform-s3-backend-locking",
    query: "Terraform S3 backend DynamoDB state locking documentation",
    purpose: "Find the Terraform S3 backend documentation for DynamoDB state locking",
    kind: "exact-lookup",
    domain: "infrastructure",
    target: {
      label: "Terraform S3 backend documentation",
      matcher: { type: "exact", url: "https://developer.hashicorp.com/terraform/language/backend/s3" },
    },
  },
  {
    id: "typescript-49-satisfies",
    query: "TypeScript 4.9 satisfies operator release notes",
    kind: "exact-lookup",
    domain: "typescript",
    target: {
      label: "TypeScript 4.9 release notes",
      matcher: { type: "exact", url: "https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html" },
    },
  },
  {
    id: "requests-session-request-source",
    query: "requests Session.request source code",
    purpose: "Locate the psf/requests implementation of Session.request",
    kind: "exact-lookup",
    domain: "python-http",
    target: {
      label: "psf/requests sessions.py source",
      matcher: { type: "exact", url: "https://github.com/psf/requests/blob/main/src/requests/sessions.py" },
      note: "Source target is the current main-branch file; branch contents can move.",
    },
  },
  {
    id: "git-untrack-env-after-commit",
    query: "how to make git forget a tracked .env file now in gitignore",
    purpose: "Find the canonical answer for untracking an already committed file while keeping the local copy",
    kind: "answer-intent",
    domain: "git",
    target: {
      label: "Stack Overflow canonical question 1274057",
      matcher: {
        type: "exact",
        url: "https://stackoverflow.com/questions/1274057/how-do-i-make-git-forget-about-a-file-that-was-tracked-but-is-now-in-my-gitignore",
      },
      note: "Canonical Stack Overflow URL confirmed via the Stack Exchange API; direct curl received 403.",
    },
  },
  {
    id: "find-prune-exclude-directory",
    query: "linux find exclude directory prune",
    purpose: "Find the GNU find manual guidance for skipping a directory subtree with -prune",
    kind: "answer-intent",
    domain: "linux",
    target: {
      label: "GNU findutils manual",
      matcher: { type: "path-prefix", url: "https://www.gnu.org/software/findutils/manual/" },
      note: "Tightly scoped manual prefix accepts any page under the GNU findutils manual; the host sometimes reset automated HTTP checks.",
    },
  },
  {
    id: "openssl-cert-expiry-command",
    query: "openssl check certificate expiration date command",
    purpose: "Find OpenSSL x509 documentation for reading a certificate's end date",
    kind: "answer-intent",
    domain: "tls",
    target: {
      label: "OpenSSL x509 documentation (3.0)",
      matcher: { type: "exact", url: "https://docs.openssl.org/3.0/man1/openssl-x509/" },
    },
  },
  {
    id: "docker-cache-copy-package-json",
    query: "Docker build cache invalidation COPY package.json npm install",
    purpose: "Find Docker's documentation explaining how COPY and dependency files invalidate build cache layers",
    kind: "answer-intent",
    domain: "containers",
    target: {
      label: "Docker build cache invalidation documentation",
      matcher: { type: "exact", url: "https://docs.docker.com/build/cache/invalidation/" },
    },
  },
  {
    id: "github-actions-workflow-dispatch-inputs",
    query: "GitHub Actions workflow_dispatch inputs required default",
    purpose: "Find GitHub's workflow_dispatch input syntax and defaults documentation",
    kind: "answer-intent",
    domain: "ci-cd",
    target: {
      label: "GitHub Actions events that trigger workflows",
      matcher: {
        type: "exact",
        url: "https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows",
      },
      note: "Uses the final canonical URL after GitHub Docs' redirect.",
    },
  },
  {
    id: "fastapi-dependency-yield-cleanup",
    query: "FastAPI dependency yield cleanup after response",
    purpose: "Find FastAPI documentation for dependencies with yield and exit cleanup ordering",
    kind: "answer-intent",
    domain: "python-web",
    target: {
      label: "FastAPI dependencies with yield tutorial",
      matcher: { type: "exact", url: "https://fastapi.tiangolo.com/tutorial/dependencies/dependencies-with-yield/" },
    },
  },
  {
    id: "sqlalchemy-delete-orphan-cascade",
    query: "SQLAlchemy ORM delete-orphan cascade relationship",
    purpose: "Find SQLAlchemy ORM documentation for delete-orphan cascade behavior",
    kind: "answer-intent",
    domain: "python-orm",
    target: {
      label: "SQLAlchemy 2.0 ORM cascades documentation",
      matcher: { type: "exact", url: "https://docs.sqlalchemy.org/en/20/orm/cascades.html" },
    },
  },
  {
    id: "react-useeffect-cleanup",
    query: "React useEffect cleanup function documentation",
    purpose: "Find React's useEffect reference for returning a cleanup function",
    kind: "answer-intent",
    domain: "react",
    target: {
      label: "React useEffect reference",
      matcher: { type: "exact", url: "https://react.dev/reference/react/useEffect" },
    },
  },
  {
    id: "oauth-pkce-s256",
    query: "OAuth 2.0 PKCE code_challenge_method S256 RFC",
    purpose: "Find the PKCE RFC section specifying the S256 code challenge method",
    kind: "exact-lookup",
    domain: "auth-standards",
    target: {
      label: "RFC 7636 Proof Key for Code Exchange",
      matcher: { type: "exact", url: "https://www.rfc-editor.org/rfc/rfc7636.html#section-4.2" },
      note: "Matches the RFC page; the section fragment is ignored.",
    },
  },
];

export const TARGET_CHECK_DATE = "2026-12-19";

export const TARGET_CHECK_NOTES =
  "Target URLs were checked with public HTTP requests on " +
  TARGET_CHECK_DATE +
  "; Stack Overflow's canonical link was confirmed via the Stack Exchange API after HTTP 403, GNU findutils returned 200 for its manual on retry after one connection reset, and the GitHub Actions target is the final canonical URL after redirect. A reachable target URL does not prove the page fully answers the query.";
