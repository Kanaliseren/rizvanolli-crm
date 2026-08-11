FROM eceasy/cli-proxy-api:v7.2.128@sha256:3f7a734784f4cc2c86f6268929caff1b0c178fe600fdaa12cefe884dc4cae841

COPY config.yaml /CLIProxyAPI/config.yaml
COPY entrypoint.sh /CLIProxyAPI/entrypoint.sh

RUN chmod 0555 /CLIProxyAPI/entrypoint.sh

ENTRYPOINT ["/CLIProxyAPI/entrypoint.sh"]
CMD ["/CLIProxyAPI/CLIProxyAPI", "-config", "/CLIProxyAPI/config.yaml"]
