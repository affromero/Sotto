"""Check single-project rollback before resuming queues."""

from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import re
import subprocess
import sys


spec = spec_from_file_location(
    'compatibility_review',
    Path(__file__).parents[1] / 'compatibility-review.py',
)
if spec is None or spec.loader is None:
    raise RuntimeError('Compatibility review helper is unavailable')
review = module_from_spec(spec)
spec.loader.exec_module(review)


def check_stop(service: str, runtime: dict[str, str], proof: object) -> None:
    if not isinstance(proof, dict):
        raise ValueError('Stopped runtime proof required')
    code = proof.get('exitCode')
    allowed = (0, 143) if service == 'web' else (0,)
    if type(code) is not int or code not in allowed:
        raise ValueError('Unclean previous shutdown')
    if proof != {
        'containerId': runtime['containerId'],
        'imageId': runtime['imageId'],
        'exitCode': code,
    }:
        raise ValueError('Stop proof differs from reviewed runtime')


def check_state(row: dict[str, object]) -> None:
    host, state = row.get('HostConfig'), row.get('State')
    if not isinstance(host, dict) or host.get('RestartPolicy') != {
        'Name': 'unless-stopped', 'MaximumRetryCount': 0,
    }:
        raise ValueError('Restored restart policy changed')
    if (
        not isinstance(state, dict) or state.get('Status') != 'running'
        or state.get('Error') != ''
        or any(state.get(k) is not False for k in (
            'Dead', 'Paused', 'Restarting',
        ))
    ):
        raise ValueError('Restored runtime is not running cleanly')
    if 'Health' in state and (
        not isinstance(state['Health'], dict)
        or state['Health'].get('Status') != 'healthy'
    ):
        raise ValueError('Restored runtime failed health check')


def verify(bound: Path, stopped: Path) -> dict[str, str]:
    continuity = review.bound_continuity(bound)
    previous = review.previous_runtimes(continuity)
    proof = review.mapping(review.read_bytes(stopped, private=True))
    if set(previous) != set(proof):
        raise ValueError('Exact stopped service set required')
    project = os.environ['SOTTO_STACK']
    restored: dict[str, str] = {}
    for service, runtime in previous.items():
        check_stop(service, runtime, proof[service])
        ids = review.service_ids(project, service)
        if len(ids) != 1 or not re.fullmatch(r'[a-f0-9]{64}', ids[0]):
            raise ValueError('Unique restored service required')
        row = review.inspect_enabled_runtime(
            ids[0], runtime['imageId'], continuity['previousReleaseSha'],
            project, service,
            activation_mode=runtime.get('activationMode', 'release-record'),
        )
        check_state(row)
        restored[service] = ids[0]
    for service, identifier in restored.items():
        if review.service_ids(project, service) != [identifier]:
            raise ValueError('Restored runtime changed during verification')
    return restored


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Supply the bound review and stopped proof')
    try:
        print(json.dumps(verify(Path(sys.argv[1]), Path(sys.argv[2]))))
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        raise SystemExit('Rollback verification failed: ' + str(error)) from error
