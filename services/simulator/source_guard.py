"""Limits for OpenQASM 2 sources, applied before Qiskit parses them.

Qiskit only ever sees the normalized text returned here, so comments and include
statements are interpreted in one place. Mirrors src/lib/qrouter/sourceGuard.ts.
"""

from __future__ import annotations

import re

MAX_DECLARED_QUBITS = 1_024
MAX_DECLARED_CLBITS = 4_096
MAX_OPERATIONS = 200_000
MAX_GATE_DEPTH = 32
MAX_PAREN_DEPTH = 64
MAX_STATEMENT_LENGTH = 32_768
STANDARD_INCLUDES = ("qelib1.inc", "stdgates.inc")

_TOKEN = re.compile(
    r"(?P<space>\s+)|(?P<string>\"[^\"\r\n]*\"|'[^'\r\n]*')"
    r"|(?P<number>\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)|(?P<word>[^\W\d]\w*)|(?P<other>.)",
    re.DOTALL,
)
_LINE_END = re.compile(r"[\r\n]")
_WORDS = re.compile(r"(?<![\w.])[^\W\d]\w*")
_REGISTER = re.compile(r"(qreg|creg)\s+([^\W\d]\w*)\s*\[\s*(\d+)\s*\]")
_GATE_WORD = re.compile(r"(?<!\w)gate(?!\w)")
_CONDITION = re.compile(r"^(?:if\s*\([^)]*\)\s*)+")
_SIGN_RUN = re.compile(r"(?:[-+]\s?){65,}")


class SourceLimitError(ValueError):
    """The source is outside what the worker accepts. The message is safe to return."""


def _skip_trivia(source: str, index: int) -> int:
    while index < len(source):
        if source[index].isspace():
            index += 1
        elif source.startswith("//", index):
            end = _LINE_END.search(source, index)
            index = end.start() if end else len(source)
        elif source.startswith("/*", index):
            end_at = source.find("*/", index + 2)
            if end_at < 0:
                raise SourceLimitError("Unterminated block comment.")
            index = end_at + 2
        else:
            break
    return index


def _include_error() -> SourceLimitError:
    return SourceLimitError(f"Only the standard includes are allowed ({', '.join(STANDARD_INCLUDES)}).")


def normalize(source: str) -> str:
    """Drops comments, collapses whitespace and canonicalizes the standard includes."""
    output: list[str] = []
    gap = ""
    index = 0
    while index < len(source):
        after = _skip_trivia(source, index)
        if after > index:
            if "\n" in source[index:after]:
                gap = "\n"
            elif not gap:
                gap = " "
            index = after
            continue
        match = _TOKEN.match(source, index)
        text, kind = match.group(0), match.lastgroup
        index = match.end()
        if kind == "other" and text in "\"'":
            raise SourceLimitError("Unterminated string literal.")
        if kind == "string" and re.search(r"[;{}\[\]/\\]", text[1:-1]):
            raise SourceLimitError("String literals may not contain punctuation or paths.")
        if kind == "word" and text.lower() == "include":
            index = _skip_trivia(source, index)
            name = _TOKEN.match(source, index)
            if not name or name.lastgroup != "string" or name.group(0)[1:-1] not in STANDARD_INCLUDES:
                raise _include_error()
            index = _skip_trivia(source, name.end())
            if not source.startswith(";", index):
                raise _include_error()
            index += 1
            text = f'include "{name.group(0)[1:-1]}";'
        output.append(gap)
        output.append(text)
        gap = ""
    return "".join(output)


def _split(source: str):
    """Returns (top-level statements, gate definitions as (header, body statements))."""
    statements: list[str] = []
    definitions: list[tuple[str, list[str]]] = []
    body: list[str] | None = None
    start = 0
    for match in re.finditer(r"[;{}]", source):
        text = source[start:match.start()].strip()
        start = match.end()
        if len(text) > MAX_STATEMENT_LENGTH:
            raise SourceLimitError("A statement is too long.")
        mark = match.group(0)
        if mark == "{":
            if body is not None or not re.match(r"gate\b", text) or _GATE_WORD.search(text[4:]):
                raise SourceLimitError("Braces are only supported around gate definitions.")
            body = []
            definitions.append((text, body))
            continue
        if _GATE_WORD.search(text):
            raise SourceLimitError("Malformed gate definition.")
        if text:
            (statements if body is None else body).append(text)
        if mark == "}":
            if body is None:
                raise SourceLimitError("Unbalanced braces in program.")
            body = None
    if body is not None:
        raise SourceLimitError("Unbalanced braces in program.")
    tail = source[start:].strip()
    if len(tail) > MAX_STATEMENT_LENGTH:
        raise SourceLimitError("A statement is too long.")
    if tail:
        statements.append(tail)
    return statements, definitions


def _check_expression(statement: str) -> None:
    depth = 0
    for character in statement:
        if character == "(":
            depth += 1
            if depth > MAX_PAREN_DEPTH:
                raise SourceLimitError("An expression is nested too deeply.")
        elif character == ")":
            depth -= 1
    if _SIGN_RUN.search(statement):
        raise SourceLimitError("An expression is nested too deeply.")


def check_source(source: str) -> tuple[str, int]:
    """Returns the normalized source and its expanded operation count, or raises SourceLimitError."""
    normalized = normalize(source)
    statements, definitions = _split(normalized)

    registers: dict[str, int] = {}
    totals = {"qreg": 0, "creg": 0}
    for statement in statements:
        if not re.match(r"(?:qreg|creg)\b", statement):
            continue
        match = _REGISTER.fullmatch(statement)
        if not match:
            raise SourceLimitError("Malformed register declaration.")
        kind, name, size = match.group(1), match.group(2), int(match.group(3))
        totals[kind] += size
        registers[name] = max(size, registers.get(name, 0))
    if totals["qreg"] > MAX_DECLARED_QUBITS:
        raise SourceLimitError(f"More than {MAX_DECLARED_QUBITS} qubits are declared.")
    if totals["creg"] > MAX_DECLARED_CLBITS:
        raise SourceLimitError(f"More than {MAX_DECLARED_CLBITS} classical bits are declared.")

    too_many = SourceLimitError(f"The circuit expands to more than {MAX_OPERATIONS} operations.")
    # OpenQASM 2 requires a gate to be defined before use, so one pass is enough.
    gates: dict[str, tuple[int, int]] = {}
    defined = 0
    for header, body in definitions:
        names = _WORDS.findall(header)
        size, depth = 0, 1
        for statement in body:
            _check_expression(statement)
            words = _WORDS.findall(_CONDITION.sub("", statement))
            inner_size, inner_depth = gates.get(words[0] if words else "", (1, 0))
            size += inner_size
            depth = max(depth, inner_depth + 1)
            if size > MAX_OPERATIONS:
                raise too_many
        if depth > MAX_GATE_DEPTH:
            raise SourceLimitError("Gate definitions are nested too deeply.")
        if len(names) > 1:
            gates[names[1]] = (max(1, size), depth)
        defined += max(1, size)
        if defined > MAX_OPERATIONS:
            raise too_many

    operations = 0
    for statement in statements:
        _check_expression(statement)
        if re.match(r"(?:OPENQASM|include|qreg|creg|opaque)\b", statement):
            continue
        rest = _CONDITION.sub("", statement)
        words = _WORDS.findall(rest)
        width = 1
        for match in _WORDS.finditer(rest):
            size = registers.get(match.group(0), 0)
            if size > width and not rest[match.end():].lstrip().startswith("["):
                width = size
        operations += gates.get(words[0] if words else "", (1, 0))[0] * width
        if operations > MAX_OPERATIONS:
            raise too_many
    return normalized, operations
