"""Trava de migração: o histórico do Alembic tem que ter UMA cabeça só.

Duas sessões (PC e nuvem) criam migrações em paralelo. Cada uma aponta `down_revision` para o head
que viu; ao juntar as duas linhas aparecem dois heads e o `alembic upgrade head` do deploy quebra
("Multiple head revisions"). Este teste falha no CI antes disso chegar em produção.

Quem criou o segundo head corrige: a migração mais nova passa a apontar `down_revision` para o head
da outra (regra 4 de docs/COORDENACAO.md).
"""
from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory

BACKEND = Path(__file__).resolve().parents[1]


def _script() -> ScriptDirectory:
    cfg = Config(str(BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND / "alembic"))
    return ScriptDirectory.from_config(cfg)


def test_historico_do_alembic_tem_uma_cabeca():
    heads = _script().get_heads()
    assert len(heads) == 1, (
        f"O Alembic tem {len(heads)} cabeças: {sorted(heads)}. Duas migrações apontam para o mesmo "
        "pai. Faça a mais nova apontar `down_revision` para a outra cabeça (docs/COORDENACAO.md, regra 4)."
    )


def test_todas_as_migracoes_tem_pai_existente():
    script = _script()
    # base="base", head="heads": percorre todas as cabeças (o padrão levanta erro quando há mais de uma,
    # e quem avisa disso é o outro teste, com a mensagem certa).
    revisoes = list(script.walk_revisions(base="base", head="heads"))
    conhecidas = {rev.revision for rev in revisoes}
    orfas = []
    for rev in revisoes:
        pais = rev.down_revision
        if pais is None:
            continue
        for pai in (pais if isinstance(pais, (tuple, list)) else (pais,)):
            if pai not in conhecidas:
                orfas.append((rev.revision, pai))
    assert not orfas, f"Migração apontando para pai que não existe: {orfas}"
