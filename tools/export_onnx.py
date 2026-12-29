"""Export the two trained checkpoints to single-file ONNX and check them.

Run:  python -I -X utf8 tools/export_onnx.py <resnet18.pt> <unet.pt>

Both graphs take a static batch of 1 and return RAW LOGITS (no sigmoid):
  resnet18.onnx  input "input" float32[1,3,224,224] (ImageNet-normalised) -> "logit" [1,1]
  unet.onnx      input "input" float32[1,1,256,256] (gray / 255)          -> "logits" [1,1,256,256]
The sigmoid is applied in app/js/engine.worker.js.
"""
import argparse
from pathlib import Path

import cv2
import numpy as np
import onnx
import onnxruntime as ort
import segmentation_models_pytorch as smp
import torch
import torchvision

PROJECT = Path(__file__).resolve().parent.parent
OUT = PROJECT / "app" / "models"
MEAN = np.array([0.485, 0.456, 0.406], np.float32)[:, None, None]
STD = np.array([0.229, 0.224, 0.225], np.float32)[:, None, None]


def load_models(resnet_path, unet_path):
    resnet = torchvision.models.resnet18()
    resnet.fc = torch.nn.Linear(512, 1)
    resnet.load_state_dict(torch.load(resnet_path, map_location="cpu", weights_only=True))
    unet = smp.Unet("resnet18", encoder_weights=None, in_channels=1, classes=1)
    unet.load_state_dict(torch.load(unet_path, map_location="cpu", weights_only=True))
    return resnet.eval(), unet.eval()


def resnet_input(gray):
    x = cv2.resize(gray, (224, 224), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
    return ((np.stack([x] * 3) - MEAN) / STD)[None].astype(np.float32)


def unet_input(gray):
    x = cv2.resize(gray, (256, 256), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
    return x[None, None]


def export(model, shape, path, output):
    torch.onnx.export(model, (torch.zeros(shape),), str(path), input_names=["input"], output_names=[output],
                      opset_version=18, dynamo=True, external_data=False)
    proto = onnx.load(str(path), load_external_data=False)
    onnx.checker.check_model(proto, full_check=True)
    assert not any(t.data_location == onnx.TensorProto.EXTERNAL for t in proto.graph.initializer), path
    print(path.name, path.stat().st_size, "bytes; ops", sorted({n.op_type for n in proto.graph.node}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("resnet_checkpoint", type=Path)
    parser.add_argument("unet_checkpoint", type=Path)
    args = parser.parse_args()
    photos = sorted((PROJECT / "app" / "data" / "photos").glob("*/*.png"))
    if not photos:
        parser.error("Prepare app/data/photos before exporting the models.")
    resnet, unet = load_models(args.resnet_checkpoint, args.unet_checkpoint)
    OUT.mkdir(parents=True, exist_ok=True)
    with torch.no_grad():
        export(resnet, (1, 3, 224, 224), OUT / "resnet18.onnx", "logit")
        export(unet, (1, 1, 256, 256), OUT / "unet.onnx", "logits")
        for name, model, prepare in (("resnet18", resnet, resnet_input), ("unet", unet, unet_input)):
            session = ort.InferenceSession(str(OUT / f"{name}.onnx"), providers=["CPUExecutionProvider"])
            worst = 0.0
            for photo in photos:
                gray = cv2.imdecode(np.fromfile(photo, np.uint8), cv2.IMREAD_GRAYSCALE)
                x = prepare(gray)
                got = torch.sigmoid(torch.from_numpy(session.run(None, {"input": x})[0]))
                worst = max(worst, float((got - torch.sigmoid(model(torch.from_numpy(x)))).abs().max()))
            print(name, "photos", len(photos), "max |sigmoid difference| PyTorch vs onnxruntime", worst)
            assert worst < 1e-4


if __name__ == "__main__":
    main()
