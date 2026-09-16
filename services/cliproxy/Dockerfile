FROM eceasy/cli-proxy-api:v7.3.5@sha256:5b242cde0af975ab21613a763a1fadfe6a87451cd4187cd665aa0447cdb70a09

COPY config.yaml /CLIProxyAPI/config.yaml
COPY entrypoint.sh /CLIProxyAPI/entrypoint.sh

RUN chmod 0555 /CLIProxyAPI/entrypoint.sh

ENTRYPOINT ["/CLIProxyAPI/entrypoint.sh"]
CMD ["/CLIProxyAPI/CLIProxyAPI", "-config", "/CLIProxyAPI/config.yaml"]
