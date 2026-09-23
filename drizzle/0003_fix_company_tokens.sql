-- Fix ATS type migrations (companies that moved to a different ATS)
UPDATE companies SET ats_type = 'lever'      WHERE name = 'Cloudinary'       AND ats_type = 'greenhouse';
UPDATE companies SET ats_type = 'lever'      WHERE name = 'LogRocket'        AND ats_type = 'greenhouse';
UPDATE companies SET ats_type = 'ashby'      WHERE name = 'Cohere'           AND ats_type = 'greenhouse';
UPDATE companies SET ats_type = 'ashby'      WHERE name = 'Zapier'           AND ats_type = 'greenhouse';
UPDATE companies SET ats_type = 'ashby'      WHERE name = 'Buffer'           AND ats_type = 'lever';
UPDATE companies SET ats_type = 'greenhouse' WHERE name = 'Coinbase'         AND ats_type = 'lever';
UPDATE companies SET ats_type = 'greenhouse' WHERE name = 'Robinhood'        AND ats_type = 'lever';
UPDATE companies SET ats_type = 'greenhouse' WHERE name = 'Square / Block'   AND ats_type = 'lever';
UPDATE companies SET ats_type = 'ashby'      WHERE name = 'Loom'             AND ats_type = 'lever';
UPDATE companies SET ats_type = 'ashby'      WHERE name = 'Preply'           AND ats_type = 'lever';
UPDATE companies SET ats_type = 'lever'      WHERE name = 'Trendyol'         AND ats_type = 'greenhouse';
UPDATE companies SET ats_type = 'lever'      WHERE name = 'Dream Games'      AND ats_type = 'greenhouse';
UPDATE companies SET ats_type = 'lever'      WHERE name = 'Spotify'          AND ats_type = 'greenhouse';

-- Mark dead greenhouse tokens inactive
UPDATE companies SET is_active = false WHERE name IN (
  'Automattic', 'Zendesk', 'Notion', 'Miro', 'Sentry', 'Confluent',
  'dbt Labs', 'Airbyte', 'Render', '1Password', 'Deel', 'Rippling',
  'HashiCorp', 'DigitalOcean', 'Stytch', 'Monday.com', 'FullStory',
  'Hotjar', 'Heap', 'Help Scout', 'Front', 'Shopify', 'Coda',
  'Weaviate', 'Pinecone', 'Hugging Face', 'Weights & Biases', 'Qdrant',
  'Mistral AI', 'Oyster', 'Multiplier', 'Workable', 'Personio',
  'Klarna', 'Revolut', 'Starling Bank', 'Plaid', 'Alan', 'Treatwell',
  'Factorial', 'Lottie Files', 'Hygraph', 'Prismic', 'Retool',
  'Brainly', 'Turnitin'
) AND ats_type = 'greenhouse';

-- Mark dead lever tokens inactive
UPDATE companies SET is_active = false WHERE name IN (
  'Doist', 'Whimsical', 'Maze', 'Pitch', 'Remote First Capital', 'Printful'
) AND ats_type = 'lever';

-- Mark dead ashby tokens inactive
UPDATE companies SET is_active = false WHERE name IN (
  'Liveblocks', 'PlanetScale', 'Neon', 'Turso', 'Fly.io', 'PropelAuth',
  'Loops', 'Turntable'
) AND ats_type = 'ashby';

-- Mark dead Turkish/international greenhouse tokens inactive
UPDATE companies SET is_active = false WHERE name IN (
  'Getir', 'Peak Games', 'Midas', 'Yemeksepeti', 'Colendi', 'iyzico',
  'Craftgate', 'Commencis', 'Armut', 'Jotform', 'Delivery Hero Turkey',
  'Logiwa', 'Prisync', 'Good Job Games', 'Zynga Turkey'
) AND ats_type = 'greenhouse';

UPDATE companies SET is_active = false WHERE name IN (
  'Meta', 'Booking.com', 'Expedia', 'Trivago', 'Delivery Hero',
  'Zalando', 'TeamViewer', 'Criteo', 'Leboncoin', 'Uber',
  'SoundCloud', 'Canva', 'Atlassian'
) AND ats_type = 'greenhouse';
