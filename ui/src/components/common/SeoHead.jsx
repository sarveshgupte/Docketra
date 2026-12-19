import { useEffect } from 'react';

const DEFAULT_ORIGIN = 'https://docketshq.com';
const DEFAULT_TITLE = 'DocketsHQ — The Company Brain for Indian Professional Firms';
const DEFAULT_DESC = 'Manage client dockets, MCA deadlines, and team tasks in one workspace built for Indian CS, CA, and legal firms. Start your 1-year free pilot.';
const DEFAULT_IMAGE = 'https://docketshq.com/og-image.png';

const buildBreadcrumbSchema = (pathname, pageTitle) => {
  const cleanPath = String(pathname || '/').split('?')[0].replace(/\/+$/, '') || '/';
  if (cleanPath === '/') return null;
  const segments = cleanPath.split('/').filter(Boolean);
  const label = String(pageTitle || segments[segments.length - 1]).split(/[|—•]/)[0].trim();
  const items = [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${DEFAULT_ORIGIN}/` },
  ];
  let current = '';
  segments.forEach((segment, index) => {
    current += `/${segment}`;
    const isLast = index === segments.length - 1;
    const name = isLast ? label : segment.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    items.push({ '@type': 'ListItem', position: index + 2, name, item: `${DEFAULT_ORIGIN}${current}` });
  });
  return { '@type': 'BreadcrumbList', itemListElement: items };
};

const setMetaTag = (attrName, attrValue, content) => {
  if (typeof document === 'undefined' || !content) return;
  let element = document.querySelector(`meta[${attrName}="${attrValue}"]`);
  if (!element) {
    element = document.createElement('meta');
    element.setAttribute(attrName, attrValue);
    document.head.appendChild(element);
  }
  element.setAttribute('content', content);
};

const setCanonicalTag = (url) => {
  if (typeof document === 'undefined' || !url) return;
  let link = document.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', url);
};

/**
 * Reusable client-side head manager for page-level SEO & OpenGraph tags
 */
export const SeoHead = ({
  title = DEFAULT_TITLE,
  description = DEFAULT_DESC,
  canonicalPath = '/',
  canonicalUrl,
  ogImage = DEFAULT_IMAGE,
  ogType = 'website',
  jsonLd,
  noIndex = false,
}) => {
  useEffect(() => {
    if (typeof document === 'undefined') return;

    const originalTitle = document.title;
    document.title = title;

    const resolvedCanonical = canonicalUrl || `${DEFAULT_ORIGIN}${canonicalPath.startsWith('/') ? canonicalPath : `/${canonicalPath}`}`;

    setMetaTag('name', 'description', description);
    setCanonicalTag(resolvedCanonical);

    setMetaTag('property', 'og:title', title);
    setMetaTag('property', 'og:description', description);
    setMetaTag('property', 'og:url', resolvedCanonical);
    setMetaTag('property', 'og:image', ogImage);
    setMetaTag('property', 'og:image:alt', title);
    setMetaTag('property', 'og:locale', 'en_IN');
    setMetaTag('property', 'og:type', ogType);

    setMetaTag('name', 'twitter:card', 'summary_large_image');
    setMetaTag('name', 'twitter:title', title);
    setMetaTag('name', 'twitter:description', description);
    setMetaTag('name', 'twitter:image', ogImage);

    if (noIndex) {
      setMetaTag('name', 'robots', 'noindex, nofollow');
    } else {
      setMetaTag('name', 'robots', 'index, follow');
    }

    const breadcrumb = !noIndex ? buildBreadcrumbSchema(canonicalPath, title) : null;
    let payload = null;
    if (jsonLd && breadcrumb) {
      const { '@context': _ctx, ...routeSchema } = jsonLd;
      payload = { '@context': 'https://schema.org', '@graph': [routeSchema, breadcrumb] };
    } else if (jsonLd) {
      payload = jsonLd;
    } else if (breadcrumb) {
      payload = { '@context': 'https://schema.org', ...breadcrumb };
    }

    let scriptTag = document.getElementById('route-jsonld');
    if (payload) {
      if (!scriptTag) {
        scriptTag = document.createElement('script');
        scriptTag.id = 'route-jsonld';
        scriptTag.type = 'application/ld+json';
        document.head.appendChild(scriptTag);
      }
      scriptTag.textContent = JSON.stringify(payload);
    } else if (scriptTag) {
      scriptTag.remove();
    }

    return () => {
      document.title = originalTitle;
      const cleanupScript = document.getElementById('route-jsonld');
      if (cleanupScript) cleanupScript.remove();
    };
  }, [title, description, canonicalPath, canonicalUrl, ogImage, ogType, jsonLd, noIndex]);

  return null;
};

export default SeoHead;
