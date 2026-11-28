"""Sampled frames must stay inside one provider request body."""
import base64
import io
import os
import random
os.environ.update(DATABASE_URL='', MODELBEST_API_KEY='', BOT_TOKEN='',
                  PYTHON_DOTENV_DISABLED='1', PYTHONDONTWRITEBYTECODE='1')
import unittest
from PIL import Image

from module.resource_analysis.evidence import MAX_IMAGE_PAYLOAD_BYTES, limit_image_payload


def frame(size=(1024, 1024), quality=95):
    # Noise keeps the JPEG large enough to exercise the budget path.
    random.seed(7)
    image = Image.new("RGB", size)
    image.putdata([(random.randrange(256), random.randrange(256), random.randrange(256))
                   for _ in range(size[0] * size[1])])
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=quality)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


class PayloadBudgetTest(unittest.TestCase):
    def test_small_payload_is_untouched(self):
        images = [frame((64, 64)) for _ in range(3)]
        kept, note = limit_image_payload(images, budget=MAX_IMAGE_PAYLOAD_BYTES)
        self.assertEqual(images, kept)
        self.assertIsNone(note)

    def test_oversized_payload_is_downscaled_below_the_budget(self):
        budget = 300 * 1024
        images = [frame() for _ in range(8)]
        kept, note = limit_image_payload(images, budget=budget)
        self.assertTrue(note)
        self.assertLessEqual(sum(len(item) for item in kept), budget)
        self.assertTrue(all(item.startswith("data:image/jpeg;base64,") for item in kept))

    def test_real_default_budget_stays_under_the_provider_limit(self):
        self.assertLess(MAX_IMAGE_PAYLOAD_BYTES, 23 * 1024 * 1024)
        images = [frame() for _ in range(24)]
        kept, _ = limit_image_payload(images)
        self.assertLessEqual(sum(len(item) for item in kept), MAX_IMAGE_PAYLOAD_BYTES)


if __name__ == "__main__":
    unittest.main()
