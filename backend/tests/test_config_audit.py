"""Automated AST audit and regression tests for app.core.config exports and Settings."""

from __future__ import annotations

import ast
import importlib
from pathlib import Path

from app.core import config
from app.core.config import Settings

REPO_ROOT = Path(__file__).resolve().parents[2]
AUDIT_DIRS = ("backend/app", "backend/tests", "backend/migrations", "scripts")
SKIP_DIR_NAMES = {
    ".git",
    ".ruff_cache",
    ".venv",
    ".venv_demucs",
    ".venv_omr",
    "__pycache__",
    "node_modules",
}


def _collect_python_files() -> list[Path]:
    files: list[Path] = []
    for rel_dir in AUDIT_DIRS:
        base = REPO_ROOT / rel_dir
        if not base.exists():
            continue
        for path in sorted(base.rglob("*.py")):
            if any(part in SKIP_DIR_NAMES for part in path.parts):
                continue
            files.append(path)
    return files


def _is_dotted_chain(node: ast.AST, parts: tuple[str, ...]) -> bool:
    cur: ast.AST = node
    for expected in reversed(parts[1:]):
        if not isinstance(cur, ast.Attribute) or cur.attr != expected:
            return False
        cur = cur.value
    return isinstance(cur, ast.Name) and cur.id == parts[0]


def test_all_static_config_imports_and_attribute_references_resolve() -> None:
    """Every static `app.core.config` import and attribute access across backend & scripts must resolve."""
    py_files = _collect_python_files()
    assert len(py_files) >= 50

    import_sites = 0
    missing_symbols: list[tuple[str, int, str]] = []
    stale_app_config_imports: list[tuple[str, int, str]] = []

    for path in py_files:
        rel = path.relative_to(REPO_ROOT).as_posix()
        source = path.read_text(encoding="utf-8", errors="replace")
        tree = ast.parse(source, filename=str(path))

        module_aliases: set[str] = set()
        uses_unaliased_dotted_import = False

        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom):
                mod = node.module or ""
                if mod == "app.config" or mod.startswith("app.config."):
                    stale_app_config_imports.append((rel, node.lineno, f"from {mod} import ..."))
                elif mod == "app.core.config":
                    import_sites += 1
                    for alias in node.names:
                        if alias.name != "*" and not hasattr(config, alias.name):
                            missing_symbols.append(
                                (rel, node.lineno, f"from app.core.config import {alias.name}")
                            )
                elif mod == "app.core":
                    for alias in node.names:
                        if alias.name == "config":
                            import_sites += 1
                            module_aliases.add(alias.asname or alias.name)
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name == "app.config" or alias.name.startswith("app.config."):
                        stale_app_config_imports.append((rel, node.lineno, f"import {alias.name}"))
                    elif alias.name == "app.core.config":
                        import_sites += 1
                        if alias.asname:
                            module_aliases.add(alias.asname)
                        else:
                            uses_unaliased_dotted_import = True

        for node in ast.walk(tree):
            if not isinstance(node, ast.Attribute):
                continue
            if isinstance(node.value, ast.Name) and node.value.id in module_aliases:
                if not hasattr(config, node.attr):
                    missing_symbols.append((rel, node.lineno, f"{node.value.id}.{node.attr}"))
            elif uses_unaliased_dotted_import and _is_dotted_chain(
                node.value, ("app", "core", "config")
            ):
                if not hasattr(config, node.attr):
                    missing_symbols.append((rel, node.lineno, f"app.core.config.{node.attr}"))

    assert import_sites >= 15
    assert stale_app_config_imports == []
    assert missing_symbols == []


def test_required_gemini_module_exports_and_settings_defaults() -> None:
    """Module-level Gemini exports and Settings field defaults must match without unused aliases."""
    assert config.DEFAULT_GEMINI_VISION_MODEL == "gemini-3.8-flash"
    assert config.DEFAULT_GEMINI_THINKING_LEVEL == "LOW"
    assert config.SUPPORTED_GEMINI_3_THINKING_LEVELS == ("LOW", "MEDIUM", "HIGH")
    assert config.DEFAULT_GEMINI_25_THINKING_BUDGET == 1024
    assert config.DEFAULT_GEMINI_CONNECT_TIMEOUT_SECONDS == 10.0
    assert config.DEFAULT_GEMINI_READ_TIMEOUT_SECONDS == 90.0
    assert config.DEFAULT_GEMINI_WRITE_TIMEOUT_SECONDS == 30.0
    assert config.DEFAULT_GEMINI_POOL_TIMEOUT_SECONDS == 10.0
    assert config.GEMINI_VISION_PREFERRED_MODELS == (
        "gemini-3.8-flash",
        "gemini-2.5-flash",
        "gemini-2.0-flash",
        "gemini-2.5-pro",
    )
    assert config.GEMINI_VISION_FALLBACK_MODELS == config.GEMINI_VISION_PREFERRED_MODELS
    assert not hasattr(config, "DEFAULT_GEMINI_THINKING_BUDGET")

    fields = Settings.model_fields
    assert fields["GEMINI_API_KEY"].default == ""
    assert fields["GEMINI_VISION_MODEL"].default == config.DEFAULT_GEMINI_VISION_MODEL
    assert fields["GEMINI_THINKING_LEVEL"].default == config.DEFAULT_GEMINI_THINKING_LEVEL
    assert fields["GEMINI_25_THINKING_BUDGET"].default == config.DEFAULT_GEMINI_25_THINKING_BUDGET
    assert fields["GEMINI_API_TIMEOUT_SECONDS"].default == config.DEFAULT_GEMINI_READ_TIMEOUT_SECONDS
    assert fields["GEMINI_MAX_RETRIES"].default == 2
    assert fields["GEMINI_RETRY_MAX_WAIT_SECONDS"].default == 15.0
    assert fields["GEMINI_RETRY_JITTER_MAX_SECONDS"].default == 0.5


def test_gemini_settings_env_and_dotenv_overrides(tmp_path: Path, monkeypatch) -> None:
    """Settings must respect defaults, .env overrides, and process env precedence over .env."""
    gemini_env_vars = (
        "GEMINI_API_KEY",
        "GEMINI_VISION_MODEL",
        "GEMINI_THINKING_LEVEL",
        "GEMINI_25_THINKING_BUDGET",
        "GEMINI_API_TIMEOUT_SECONDS",
        "GEMINI_MAX_RETRIES",
        "GEMINI_RETRY_MAX_WAIT_SECONDS",
        "GEMINI_RETRY_JITTER_MAX_SECONDS",
    )
    for var_name in gemini_env_vars:
        monkeypatch.delenv(var_name, raising=False)

    clean_settings = Settings(_env_file=None)
    assert clean_settings.GEMINI_API_KEY == ""
    assert clean_settings.GEMINI_VISION_MODEL == "gemini-3.8-flash"
    assert clean_settings.GEMINI_THINKING_LEVEL == "LOW"
    assert clean_settings.GEMINI_25_THINKING_BUDGET == 1024
    assert clean_settings.GEMINI_API_TIMEOUT_SECONDS == 90.0
    assert clean_settings.GEMINI_MAX_RETRIES == 2
    assert clean_settings.GEMINI_RETRY_MAX_WAIT_SECONDS == 15.0
    assert clean_settings.GEMINI_RETRY_JITTER_MAX_SECONDS == 0.5

    dotenv_file = tmp_path / ".env"
    dotenv_file.write_text(
        "\n".join(
            [
                "GEMINI_API_KEY=dotenv-test-key",
                "GEMINI_VISION_MODEL=gemini-2.5-pro",
                "GEMINI_THINKING_LEVEL=HIGH",
                "GEMINI_25_THINKING_BUDGET=2048",
                "GEMINI_API_TIMEOUT_SECONDS=120.0",
                "GEMINI_MAX_RETRIES=4",
                "GEMINI_RETRY_MAX_WAIT_SECONDS=20.0",
                "GEMINI_RETRY_JITTER_MAX_SECONDS=1.25",
            ]
        )
        + "\n",
        encoding="utf-8",
    )

    dotenv_settings = Settings(_env_file=str(dotenv_file))
    assert dotenv_settings.GEMINI_API_KEY == "dotenv-test-key"
    assert dotenv_settings.GEMINI_VISION_MODEL == "gemini-2.5-pro"
    assert dotenv_settings.GEMINI_THINKING_LEVEL == "HIGH"
    assert dotenv_settings.GEMINI_25_THINKING_BUDGET == 2048
    assert dotenv_settings.GEMINI_API_TIMEOUT_SECONDS == 120.0
    assert dotenv_settings.GEMINI_MAX_RETRIES == 4
    assert dotenv_settings.GEMINI_RETRY_MAX_WAIT_SECONDS == 20.0
    assert dotenv_settings.GEMINI_RETRY_JITTER_MAX_SECONDS == 1.25

    monkeypatch.setenv("GEMINI_VISION_MODEL", "gemini-2.5-flash")
    monkeypatch.setenv("GEMINI_25_THINKING_BUDGET", "512")

    env_over_dotenv_settings = Settings(_env_file=str(dotenv_file))
    assert env_over_dotenv_settings.GEMINI_VISION_MODEL == "gemini-2.5-flash"
    assert env_over_dotenv_settings.GEMINI_25_THINKING_BUDGET == 512
    assert env_over_dotenv_settings.GEMINI_THINKING_LEVEL == "HIGH"


def test_fastapi_and_local_worker_startup_imports() -> None:
    """FastAPI app and local desktop worker entry-point modules must import cleanly together."""
    main_mod = importlib.import_module("app.main")
    omr_mod = importlib.import_module("app.notation.omr")
    omr_verification_mod = importlib.import_module("app.notation.omr_verification")
    worker_agent_mod = importlib.import_module("app.worker_agent")
    worker_controller_mod = importlib.import_module("app.worker_controller")
    celery_app_mod = importlib.import_module("app.workers.celery_app")
    job_runner_mod = importlib.import_module("app.workers.job_runner")

    assert hasattr(main_mod, "app")
    assert hasattr(omr_mod, "process_satb_pdf")
    assert worker_agent_mod._omr_verification is omr_verification_mod
    assert callable(worker_controller_mod.resolve_worker_python)
    assert celery_app_mod is not None
    assert job_runner_mod is not None
