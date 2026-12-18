import type { Metadata } from 'next';
import { Docs } from '../../components/site/Docs';

const description =
  'Documentation: quickstart, client setup, authentication and security, tools reference, self-hosting, limitations, and acceptable use.';

export const metadata: Metadata = {
  title: 'Docs',
  description,
  openGraph: {
    type: 'website',
    title: 'Docs',
    description,
    images: [{ url: '/og.png', width: 1200, height: 630, alt: 'Docs' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Docs',
    description,
    images: ['/og.png'],
  },
};

export default function DocsPage() {
  return <Docs />;
}
