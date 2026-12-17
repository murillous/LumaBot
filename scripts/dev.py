#!/usr/bin/env python3
"""Sobe a Luma em segundo plano, com a saída em `logs/luma.log`, para acompanhar (e para o Claude ler) em tempo real.

Uso: python scripts/dev.py <comando> [opções]
  start [--all]     sobe o bot (`pnpm dev`, sem build). Com --all, bot + dashboard (`pnpm start:all`, precisa de build)
  stop              derruba o que o `start` subiu
  restart [--all]   stop + start
  status            mostra se está no ar e o /health da API
  logs [N]          acompanha o log a partir das últimas N linhas (padrão 30); Ctrl+C sai
  tail [N]          imprime as últimas N linhas (padrão 50) e sai; serve para quem não segue o log
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.request

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOGS = os.path.join(RAIZ, "logs")
LOG = os.path.join(LOGS, "luma.log")
ESTADO = os.path.join(LOGS, "dev_state.json")
API_PORTA = 3000
# No Windows o pnpm é um .cmd: o CreateProcess só o encontra pelo caminho completo.
PNPM = shutil.which("pnpm") or "pnpm"
WINDOWS = os.name == "nt"

VERDE, AZUL, AMARELO, VERMELHO, FIM = "\033[92m", "\033[94m", "\033[93m", "\033[91m", "\033[0m"
if WINDOWS:
    os.system("")  # liga as cores ANSI no console do Windows


def info(msg):
    print(f"{AZUL}==>{FIM} {msg}")


def ok(msg):
    print(f"{VERDE}ok{FIM}  {msg}")


def erro(msg):
    print(f"{VERMELHO}erro{FIM} {msg}", file=sys.stderr)
    sys.exit(1)


def carregar_estado():
    try:
        with open(ESTADO) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def vivo(pid):
    if not pid:
        return False
    if WINDOWS:
        # No Windows, os.kill(pid, 0) encerra o processo em vez de só testar.
        r = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True, text=True)
        return str(pid) in r.stdout
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def porta_em_uso(porta):
    with socket.socket() as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", porta)) == 0


def health():
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{API_PORTA}/health", timeout=2) as r:
            return r.read().decode()
    except OSError:
        return None


def start(todos):
    if vivo(carregar_estado().get("pid")) or porta_em_uso(API_PORTA):
        erro(f"já há algo no ar (porta {API_PORTA}). Use 'stop'/'restart', ou feche o terminal que está rodando o bot.")
    if not shutil.which("pnpm"):
        erro("'pnpm' não encontrado no PATH")
    if todos and not os.path.isdir(os.path.join(RAIZ, "dist")):
        erro("--all usa o build em dist/: rode 'pnpm build' antes")
    cmd = [PNPM, "start:all" if todos else "dev"]
    os.makedirs(LOGS, exist_ok=True)
    # Processo destacado: sobrevive ao terminal e o stop mata a árvore inteira (pnpm -> node -> filhos).
    if WINDOWS:
        destacar = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW}
    else:
        destacar = {"start_new_session": True}
    # UTF-8 no log: sem isso o Node herda o codepage do console e acentos saem quebrados.
    env = dict(os.environ, FORCE_COLOR="0", NO_COLOR="1", PYTHONIOENCODING="utf-8")
    with open(LOG, "w", encoding="utf-8") as f:
        pid = subprocess.Popen(cmd, cwd=RAIZ, env=env, stdout=f, stderr=subprocess.STDOUT,
                               stdin=subprocess.DEVNULL, **destacar).pid
    with open(ESTADO, "w") as f:
        json.dump({"pid": pid, "modo": "all" if todos else "dev"}, f)
    info(f"{' '.join(cmd[1:])} (PID {pid}) -> logs/luma.log")
    for _ in range(60):
        if not vivo(pid):
            erro("o processo morreu ao subir; veja: python scripts/dev.py tail")
        if health():
            ok("API no ar. Acompanhe com: python scripts/dev.py logs")
            return
        time.sleep(0.5)
    ok("Processo vivo, API ainda subindo. Veja: python scripts/dev.py tail")


def stop():
    pid = carregar_estado().get("pid")
    if vivo(pid):
        info(f"Parando PID {pid}")
        if WINDOWS:
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True)
        else:
            import signal
            try:
                os.killpg(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
    if os.path.exists(ESTADO):
        os.remove(ESTADO)
    ok("Parado.")


def status():
    estado = carregar_estado()
    no_ar = vivo(estado.get("pid"))
    print(f"Luma: {VERDE + 'NO AR' if no_ar else VERMELHO + 'PARADA'}{FIM} (modo {estado.get('modo', '-')}, PID {estado.get('pid', '-')})")
    h = health()
    print(f"API :{API_PORTA}: {h if h else 'sem resposta'}")
    print(f"Log: {LOG}")


def linhas_finais(n):
    if not os.path.isfile(LOG):
        return []
    with open(LOG, encoding="utf-8", errors="replace") as f:
        return f.readlines()[-n:]


def tail(n):
    sys.stdout.write("".join(linhas_finais(n)))


def logs(n):
    os.makedirs(LOGS, exist_ok=True)
    if not os.path.exists(LOG):
        open(LOG, "a").close()
    with open(LOG, encoding="utf-8", errors="replace") as f:
        sys.stdout.write("".join(f.readlines()[-n:]))
        try:
            while True:
                if os.path.getsize(LOG) < f.tell():  # arquivo recriado por um novo start
                    f.seek(0)
                linha = f.readline()
                if linha:
                    sys.stdout.write(linha)
                    sys.stdout.flush()
                else:
                    time.sleep(0.1)
        except KeyboardInterrupt:
            print()


def numero(args, padrao):
    return int(args[1]) if len(args) > 1 and args[1].isdigit() else padrao


if __name__ == "__main__":
    args = sys.argv[1:]
    cmd = args[0].lower() if args else ""
    if cmd == "start":
        start("--all" in args)
    elif cmd == "stop":
        stop()
    elif cmd == "restart":
        stop()
        time.sleep(1)
        start("--all" in args)
    elif cmd == "status":
        status()
    elif cmd in ("log", "logs"):
        logs(numero(args, 30))
    elif cmd == "tail":
        tail(numero(args, 50))
    else:
        print(__doc__)
        sys.exit(0 if cmd in ("", "help", "-h", "--help") else 2)
