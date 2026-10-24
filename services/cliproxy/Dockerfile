FROM eceasy/cli-proxy-api:v8.0.32@sha256:68f6e2d691f7b71aca21cfe87c77b7076cbea26c8ef490b15619b1623a7c0699

COPY config.yaml /CLIProxyAPI/config.yaml
COPY entrypoint.sh /CLIProxyAPI/entrypoint.sh

RUN chmod 0555 /CLIProxyAPI/entrypoint.sh

ENTRYPOINT ["/CLIProxyAPI/entrypoint.sh"]
CMD ["/CLIProxyAPI/CLIProxyAPI", "-config", "/CLIProxyAPI/config.yaml"]
