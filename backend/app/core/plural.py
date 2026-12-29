"""Número com a palavra no singular ou no plural: "1 conta", "2 contas", nunca "conta(s)" (o mesmo do app em `utils/plural.ts`)."""


def plural(n, one: str, many: str) -> str:
    return f"{n} {one if int(n or 0) == 1 else many}"
