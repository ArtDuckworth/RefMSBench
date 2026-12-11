# RefMSBench evaluator 2.2 / admission 1

Install `requirements.txt` in a Python virtual environment. Run `python -m unittest discover -s /path/to/evaluator` to test scoring and admission.

## Score a recovered graph

```
python evaluate.py recovered.json --reference /controlled/reference/topology-v1.yaml --scenarios /controlled/reference/scenarios-v1.yaml --scenario-id S08 --input-profile hybrid --sampling-mode baseline --output score.json
```

## Admit a capture

Use absolute paths and a new output directory.

```
python admit.py --bundle /captures/RUN/hybrid --operator /captures/RUN/operator --reference-pack /controlled/reference --out /admitted/RUN/hybrid
python admit.py --verify /admitted/RUN/hybrid
```

Static admission requires `--evidence /captures/RUN/hybrid`. Dynamic and hybrid use their own telemetry. Give the reconstruction tool only `/admitted/RUN/PROFILE/bundle/`. Keep the hash receipt, oracle output and reference with the evaluator. QUICK verifies short runs. Full-duration scoring requires the published schedule.
