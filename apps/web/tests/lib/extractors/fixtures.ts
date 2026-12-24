export const WELL_STRUCTURED_HTML = `<!DOCTYPE html>
<html>
<head>
  <title>Test Article Title</title>
  <meta name="description" content="Test description">
  <meta name="author" content="Jane Doe">
  <meta property="og:title" content="OG Test Title">
  <meta property="og:description" content="OG description">
  <meta property="og:site_name" content="Test Site">
  <meta property="article:published_time" content="2024-01-15T10:00:00Z">
</head>
<body>
  <nav><a href="/">Home</a><a href="/about">About</a></nav>
  <header><h1>Site Header</h1></header>
  <article>
    <h1>The Main Article Title</h1>
    <p>This is the first paragraph of the article with <strong>bold text</strong> and <em>italic text</em>.</p>
    <h2>Section Two</h2>
    <p>More content here with a <a href="https://example.com">link to example</a>.</p>
    <ul>
      <li>List item one</li>
      <li>List item two</li>
      <li>List item three</li>
    </ul>
    <h3>Subsection</h3>
    <p>Final paragraph with details about the topic.</p>
  </article>
  <aside><p>Related articles sidebar</p></aside>
  <footer><p>Copyright 2024</p></footer>
  <script>console.log("should be stripped")</script>
  <style>.hidden { display: none; }</style>
</body>
</html>`;
