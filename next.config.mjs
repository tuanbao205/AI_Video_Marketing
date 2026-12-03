const config = {
  serverExternalPackages: ["playwright"],
  async redirects() {
    return [{ source: "/", destination: "/studio", permanent: false }];
  },
};

export default config;
