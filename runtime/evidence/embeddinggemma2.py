"""Local text and image adapter for Google's EmbeddingGemma 2. Called by the evidence service."""
import io
import math

from clipstral_service import identify_snapshot


class GemmaEncoder:
    name = 'google/embeddinggemma-2'
    dimensions = 768
    types = ('text/plain', 'image/jpeg', 'image/png', 'image/webp')

    def __init__(self, model_dir):
        from sentence_transformers import SentenceTransformer
        import torch
        self.device = 'cuda' if torch.cuda.is_available() else 'cpu'
        dtype = torch.bfloat16 if self.device == 'cuda' and torch.cuda.is_bf16_supported() else torch.float32
        self.revision = identify_snapshot(model_dir)
        self.model = SentenceTransformer(
            str(model_dir), device=self.device, local_files_only=True, trust_remote_code=False,
            model_kwargs={'torch_dtype': dtype},
            config_kwargs={'audio_config': None}
        )

    def encode(self, mime, data, role='document'):
        from PIL import Image
        if mime not in self.types or role not in ('document', 'query'):
            raise ValueError('Unsupported embedding input')
        options = {'normalize_embeddings': True, 'show_progress_bar': False}
        if mime == 'text/plain':
            item = data.decode('utf-8')
            if not item.strip():
                raise ValueError('Empty document')
            options['prompt_name'] = 'SearchQuery' if role == 'query' else 'Document'
        else:
            with Image.open(io.BytesIO(data)) as source:
                if source.format not in ('JPEG', 'PNG', 'WEBP') or source.width * source.height > 20_000_000 or getattr(source, 'n_frames', 1) != 1:
                    raise ValueError('Unsupported image')
                item = {'image': source.convert('RGB')}
        rows = self.model.encode([item], **options)
        vector = rows[0].tolist()
        if len(vector) != self.dimensions or not all(math.isfinite(v) for v in vector) or not math.hypot(*vector):
            raise ValueError('Incompatible embedding')
        return vector
