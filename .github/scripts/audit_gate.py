"""Barra o CI em vulnerabilidade grave de dependência (item 2.5).

Uso:
  pip-audit -r requirements.txt -f json -o pip.json; python audit_gate.py pip pip.json
  npm audit --omit=dev --json > npm.json;           python audit_gate.py npm-mobile npm.json

- npm: barra severidade alta ou crítica (dependências que vão para produção, sem as de desenvolvimento).
- pip: o pip-audit não informa severidade; barra QUALQUER vulnerabilidade conhecida do backend (é o servidor exposto).
- Exceção só pela lista .github/audit-allowlist.json, com motivo. Pacote da lista que não aparece mais é avisado (tirar).
  Chave "pacote" libera o pacote inteiro; chave "pacote:ID" (só pip) libera UM alerta e os outros do pacote continuam barrando.
- npm: o relatório lista como "grave" também quem só DEPENDE de um pacote vulnerável (ex.: expo por causa do plist). Esse pacote
  derivado é aceito só quando TODA a causa dele (os pacotes de "via" que são graves) já está na lista de exceções. Pacote com
  alerta PRÓPRIO continua barrando, mesmo que dependa de um pacote em exceção. Só a causa raiz precisa de motivo na lista.
"""
import json
import sys
from pathlib import Path

ALLOW = json.loads((Path(__file__).parent.parent / "audit-allowlist.json").read_text())


def found_pip(data: dict, single: set[str] | None = None, used: set[str] | None = None) -> dict[str, list[str]]:
    """`single`: exceções de um alerta só ("pacote:id" em minúsculas); o que for usado entra em `used`."""
    out: dict[str, list[str]] = {}
    for dep in data.get("dependencies", []):
        for v in dep.get("vulns", []):
            ids = [v["id"], *(v.get("aliases") or [])]
            hit = {f"{dep['name']}:{i}".lower() for i in ids} & (single or set())
            if hit:
                if used is not None:
                    used.update(hit)
                continue
            fix = ", ".join(v.get("fix_versions") or []) or "sem correção"
            out.setdefault(dep["name"].lower(), []).append(f"{dep['version']} {v['id']} (corrige em: {fix})")
    return out


def found_npm(data: dict) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for name, v in (data.get("vulnerabilities") or {}).items():
        if v.get("severity") not in ("high", "critical"):
            continue
        titles = [x.get("title", "") for x in v.get("via", []) if isinstance(x, dict)] or [f"via {', '.join(map(str, v.get('via', [])))}"]
        out.setdefault(name.lower(), []).append(f"{v['severity']}: {titles[0]}")
    return out


def derived_npm(data: dict) -> dict[str, list[str]]:
    """Pacotes graves SEM alerta próprio: só herdam a gravidade de pacotes de que dependem (via = só nomes)."""
    out: dict[str, list[str]] = {}
    for name, v in (data.get("vulnerabilities") or {}).items():
        if v.get("severity") not in ("high", "critical"):
            continue
        via = v.get("via", [])
        if via and not any(isinstance(x, dict) for x in via):
            out[name.lower()] = [str(x).lower() for x in via]
    return out


def excused_derived(bad: dict[str, list[str]], found: dict[str, list[str]], allow: dict[str, str], derived: dict[str, list[str]]) -> dict[str, list[str]]:
    """Dos pacotes que barrariam, quais são só derivados de causas já em exceção. Devolve nome -> causas graves (todas em exceção)."""
    excused: dict[str, list[str]] = {}
    changed = True
    while changed:
        changed = False
        for name in list(bad):
            if name in excused or name not in derived:
                continue
            causes = [x for x in derived[name] if x in found]  # só conta quem também é grave (os outros são só dependência)
            if causes and all(c in allow or c in excused for c in causes):
                excused[name] = causes
                changed = True
    return excused


def main() -> int:
    kind, path = sys.argv[1], sys.argv[2]
    data = json.loads(Path(path).read_text() or "{}")
    entries = {k.lower(): r for k, r in ALLOW.get(kind, {}).items()}
    allow = {k: r for k, r in entries.items() if ":" not in k}
    single = {k: r for k, r in entries.items() if ":" in k}
    used: set[str] = set()
    found = found_pip(data, set(single), used) if kind == "pip" else found_npm(data)
    for k in sorted(used):
        print(f"[exceção] {k}: {single[k]}")
    for k in sorted(set(single) - used):
        print(f"[aviso] {k} está na lista de exceções mas não apareceu mais: tire de .github/audit-allowlist.json")

    bad = {k: v for k, v in found.items() if k not in allow}
    if kind != "pip":
        for k, causes in sorted(excused_derived(bad, found, allow, derived_npm(data)).items()):
            print(f"[exceção derivada] {k}: só herda a gravidade de {', '.join(causes)}, que está na lista de exceções")
            del bad[k]
    for k in sorted(set(found) & set(allow)):
        print(f"[exceção] {k}: {allow[k]}")
    for k in sorted(set(allow) - set(found)):
        print(f"[aviso] {k} está na lista de exceções mas não tem mais vulnerabilidade: tire de .github/audit-allowlist.json")
    if bad:
        print(f"\nVULNERABILIDADE GRAVE em {kind}:")
        for k, items in sorted(bad.items()):
            for i in items:
                print(f"  - {k} {i}")
        print("\nAtualize a dependência (o Dependabot costuma abrir o PR) ou, se não houver risco real, registre o motivo em .github/audit-allowlist.json.")
        return 1
    print(f"{kind}: nenhuma vulnerabilidade grave fora das exceções.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
