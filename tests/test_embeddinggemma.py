import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'runtime/evidence'))
from embeddinggemma2 import GemmaEncoder


class Model:
    def __init__(self):
        self.inputs = []

    def encode(self, items, **options):
        self.inputs.append((items, options))

        class Row:
            def tolist(self):
                return [1.0] + [0.0] * 767

        return [Row()]


class GemmaAdapterTest(unittest.TestCase):
    def test_separate_prompts_and_validation(self):
        encoder = object.__new__(GemmaEncoder)
        encoder.model = Model()
        for role, prompt in [('query', 'SearchQuery'), ('document', 'Document')]:
            self.assertEqual(len(encoder.encode('text/plain', b'project evidence', role)), 768)
            self.assertEqual(encoder.model.inputs[-1][1]['prompt_name'], prompt)
        with self.assertRaises(ValueError):
            encoder.encode('video/mp4', b'ftyp')
        with self.assertRaises(ValueError):
            encoder.encode('text/plain', b'')
