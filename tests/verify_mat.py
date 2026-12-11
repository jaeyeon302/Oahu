"""Verify Oahu MATLAB Level 5 files and optionally compare a two-column .dat.

Install NumPy and SciPy in a virtual environment:
  python3 -m venv .venv && .venv/bin/pip install numpy scipy && .venv/bin/python tests/verify_mat.py file.mat
Use python3 tests/verify_mat.py file.mat [file.dat --var NAME].
Computed Fc structs add provenance fields and may pad ragged segment columns with NaN.

S = load('Trace--00000.mat');   % one struct per trace variable
c = S.C1;                        % fields: t, y, dt, t0, unit_x, unit_y, name
plot(c.t, c.y); xlabel(['t [' c.unit_x ']']); ylabel([c.name ' [' c.unit_y ']']);
d = load('C1--Trace--00000.dat');            % N-by-2: time, amplitude
disp(max(abs(d(:,1) - c.t)));                % only text rounding, about 1e-10 relative
"""

import argparse
import sys
from pathlib import Path

FIELDS = ("t", "y", "dt", "t0", "unit_x", "unit_y", "name")
FC_FIELDS = FIELDS + ("source", "processing", "recipe", "software")


def read_header(path):
    with path.open("rb") as stream:
        header = stream.read(128)
    if len(header) != 128:
        raise ValueError("MAT header is shorter than 128 bytes")
    endian = header[126:128]
    byte_order = "big" if endian == b"MI" else "little"
    version = int.from_bytes(header[124:126], byte_order)
    print(header[:116].decode("ascii").rstrip())
    print(f"Version 0x{version:04x} ({header[124:126].hex(' ')}), endian {endian!r} ({endian.hex(' ')})")
    if version != 0x0100 or endian != b"IM":
        raise ValueError("expected a little-endian Level 5 header")


def check_trace(name, value, np):
    if value.shape != (1, 1):
        raise ValueError(f"{name}: expected a scalar struct")
    trace = value[0, 0]
    fields = tuple(getattr(trace, "_fieldnames", ()))
    if fields not in (FIELDS, FC_FIELDS):
        raise ValueError(f"{name}: unexpected fields or field order")
    if fields == FC_FIELDS:
        if any(getattr(trace, field).dtype.kind not in ("S", "U") for field in FC_FIELDS[len(FIELDS):]):
            raise ValueError(f"{name}: expected text provenance fields")
    t, y = trace.t, trace.y
    if t.ndim != 2 or t.shape != y.shape:
        raise ValueError(f"{name}: expected equally shaped 2-D time and amplitude arrays")
    if trace.dt.shape != (1, 1) or trace.t0.shape != (1, 1):
        raise ValueError(f"{name}: expected scalar dt and t0")
    dt, t0 = trace.dt.item(), trace.t0.item()
    padding = np.isnan(t) if fields == FC_FIELDS else np.zeros(t.shape, dtype=bool)
    if (not np.isfinite(dt) or dt <= 0 or not np.isfinite(t0)
            or not np.all(np.isfinite(t[~padding]))):
        raise ValueError(f"{name}: expected finite times and finite positive dt")
    if np.any(padding[:-1] & ~padding[1:]) or not np.all(np.isnan(y[padding])):
        raise ValueError(f"{name}: expected trailing NaN padding in both matrices")
    # A partial-range export starts later than t0, so only check that t0 is not after the first time.
    if t.shape[0] and t.shape[1] == 1 and t[0, 0] < t0 - abs(dt) * 1e-6:
        raise ValueError(f"{name}: first time {t[0, 0]} is before t0 {t0}")
    discrepancy = np.abs(np.diff(t, axis=0) - dt)
    valid_steps = ~padding[:-1] & ~padding[1:]
    max_error = float(discrepancy[valid_steps].max(initial=0))
    # Tolerate rounding in each double addition and subtraction at the local time scale.
    scale = np.maximum(np.maximum(np.abs(t[:-1]), np.abs(t[1:])), dt)
    if np.any(discrepancy[valid_steps] > 4 * np.finfo(float).eps * scale[valid_steps]):
        raise ValueError(f"{name}: max |diff(t) - dt| = {max_error:.6g} s exceeds roundoff")
    print(f"{name} {t.shape[0]} x {t.shape[1]}, max |diff(t) - dt| = {max_error:.6g} s")
    return trace


def compare_dat(path, trace, np):
    data = np.loadtxt(path, ndmin=2)
    t = trace.t.ravel(order="F")
    y = trace.y.ravel(order="F")
    rows = np.isfinite(t)
    t, y = t[rows], y[rows]
    if not t.size and not data.size:
        print("Text export has the expected empty range")
        return
    if data.shape != (t.size, 2):
        raise ValueError(f"expected {t.size} rows and two columns in {path}")
    for index, expected, label, tolerance in ((0, t, "time", 1e-9), (1, y, "amplitude", 1e-5)):
        if not np.allclose(data[:, index], expected, rtol=tolerance, atol=0, equal_nan=True):
            raise ValueError(f"{label} in {path} exceeds relative tolerance {tolerance:g}")
    print(f"Compared both text columns across {t.size} points")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("mat", type=Path, help="Oahu Level 5 MATLAB data file")
    parser.add_argument("dat", type=Path, nargs="?", help="matching two-column waveform file")
    parser.add_argument("--var", help="struct variable to compare with the waveform file")
    args = parser.parse_args()
    if args.var and args.dat is None:
        parser.error("--var requires a .dat file")

    try:
        import numpy as np
        from scipy.io import loadmat
    except ImportError:
        print("FAIL: install NumPy and SciPy, e.g. python3 -m venv .venv && .venv/bin/pip install numpy scipy", file=sys.stderr)
        return 1

    try:
        read_header(args.mat)
        variables = loadmat(args.mat, squeeze_me=False, struct_as_record=False)
        traces = {
            name: check_trace(name, value, np)
            for name, value in variables.items()
            if name not in {"__header__", "__version__", "__globals__"}
        }
        if args.dat is not None:
            name = args.var
            if name is None and len(traces) == 1:
                name = next(iter(traces))
            if name not in traces:
                choices = ", ".join(traces) or "(none)"
                raise ValueError(f"choose a trace variable with --var; available: {choices}")
            compare_dat(args.dat, traces[name], np)
    except Exception as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1
    print("PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
